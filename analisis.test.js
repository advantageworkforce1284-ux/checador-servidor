// Pruebas del cálculo de jornadas, ajustes, reglas y bitácora contra un Postgres real. Uso: DATABASE_URL=... node analisis.test.js
// ATENCIÓN: borra todo lo que haya en esa base.
const fs = require('fs'), path = require('path'), assert = require('assert'), crypto = require('crypto');
const { Pool } = require('pg');
const { createApp } = require('./app');
const TOKEN = 'token-de-prueba';
let fallos = 0, n = 0;
async function ok(nombre, f) { n++; try { await f(); console.log('  ✓', nombre); } catch (e) { fallos++; console.log('  ✗', nombre, '\n   ', e.message); } }

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query('drop schema public cascade; create schema public;');
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  const app = createApp({ pool, adminToken: TOKEN, allowedOrigin: '*', defaultEmpresa: 'X', paginaUrl: 'https://pagina.test/' });
  const srv = app.listen(0), base = 'http://127.0.0.1:' + srv.address().port;
  const j = async (metodo, ruta, cuerpo, tok) => {
    const r = await fetch(base + ruta, { method: metodo, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    const tipo = r.headers.get('content-type') || ''; let b = null;
    if (/json/.test(tipo)) b = await r.json(); else if (/csv/.test(tipo)) b = Buffer.from(await r.arrayBuffer()).toString('utf8');
    return { status: r.status, body: b };
  };
  async function entrar(empresa, rol, correo) {
    const r = await j('POST', '/admin/usuario', { empresa, rol, correo, nombre: correo.split('@')[0] }, TOKEN);
    const l = await j('POST', '/panel/login', { empresa, correo, clave: r.body.clave });
    await j('POST', '/panel/cambiar-clave', { actual: r.body.clave, nueva: 'Buena2027clave' }, l.body.token);
    return (await j('POST', '/panel/login', { empresa, correo, clave: 'Buena2027clave' })).body.token;
  }

  // Datos: una empresa, un lunes de hace dos semanas o más
  await pool.query("insert into empresas (id, razon_social, zona_horaria, medir_distancia, sede_lat, sede_lng, radio_m, ficha) values ('X','Empresa X','America/Monterrey',true,25.6866,-100.3161,150,'{\"rfc\":\"EXX000101AA0\"}')");
  await pool.query("insert into empresas (id, razon_social, ficha) values ('Y','Empresa Y','{\"tolerancia_entrada_min\":\"20\",\"comida_max_min\":\"45\"}')");
  await pool.query("insert into turnos (empresa_id, nombre, entrada, salida) values ('X','Matutino','08:00','17:00'), ('X','Noche','22:00','06:00')");
  const E = [
    ['1', 'Ana', 'Ramírez', 'Matutino', 'Diurna', 'Fuera', 'Domingo', 'sup@x.mx'], ['2', 'Beto', 'Salas', 'Matutino', 'Diurna', 'Fuera', 'Domingo', 'sup@x.mx'],
    ['3', 'Carlos', 'Leal', 'Matutino', 'Diurna', 'Fuera', 'Domingo', 'otro@x.mx'], ['4', 'Dani', 'Ortiz', 'Noche', 'Nocturna', 'Dentro', 'Domingo', 'otro@x.mx'],
    ['5', 'Eva', 'Peña', 'Matutino', 'Diurna', 'Fuera', 'Domingo', 'otro@x.mx']];
  for (const e of E) await pool.query("insert into empleados (empresa_id, num, nombre, apellidos, turno, tipo_jornada, comida, descanso, supervisor, estatus, fecha_ingreso) values ('X',$1,$2,$3,$4,$5,$6,$7,$8,'activo','2020-01-01')", e);
  await pool.query("insert into empleados (empresa_id, num, nombre, apellidos, estatus) values ('Y','9','Zeta','Otra','activo')");
  const { rows: [t] } = await pool.query("select (now() at time zone 'America/Monterrey')::date::text as h");
  let lun = new Date(Date.parse(t.h + 'T00:00:00Z') - 16 * 86400000); lun = new Date(lun.getTime() - ((lun.getUTCDay() + 6) % 7) * 86400000);
  const dia = n => new Date(lun.getTime() + n * 86400000).toISOString().slice(0, 10);
  const D0 = dia(0), D1 = dia(1);
  async function marca(num, tipo, fecha, hora, extra) {
    const [h, m] = hora.split(':').map(Number); const dd = h >= 24 ? new Date(Date.parse(fecha + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) : fecha;
    await pool.query("insert into marcas (empresa_id, num, tipo, jornada_fecha, ts, lat, lng, idem, dist_sede_m, fuera_de_zona, bandera) values ('X',$1,$2,$3,$4,25.6866,-100.3161,$5,$6,$7,$8)",
      [num, tipo, fecha, dd + 'T' + String(h % 24).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':00-06:00', crypto.randomUUID(), (extra && extra.dist) || 10, !!(extra && extra.fuera), (extra && extra.bandera) || '']);
  }
  const dia1 = async (num, f, a, b, c, d, ex) => { await marca(num, 'ENTRADA', f, a, ex); if (b) { await marca(num, 'SALIDA_COMIDA', f, b); await marca(num, 'REGRESO_COMIDA', f, c); } if (d) await marca(num, 'SALIDA', f, d); };
  await dia1('1', D0, '08:03', '12:02', '13:01', '17:05');
  await dia1('2', D0, '08:25', '12:00', '13:10', '17:30', { fuera: true, dist: 210, bandera: 'dispositivo_compartido' });
  await dia1('3', D0, '08:00', null, null, null);
  await marca('4', 'ENTRADA', D0, '22:00'); await marca('4', 'SALIDA', D0, '30:00');
  const tokAdm = await entrar('X', 'admin', 'adm@x.mx'), tokSup = await entrar('X', 'supervisor', 'sup@x.mx'), tokY = await entrar('Y', 'admin', 'adm@y.mx');
  await adm0(); async function adm0() { await j('POST', '/admin/usuario', { rol: 'advantage', correo: 'a@adv.mx' }, TOKEN); }
  const rq = `?desde=${D0}&hasta=${D0}`;
  const jor = async (tok, q) => (await j('GET', '/panel/jornadas' + (q || rq), null, tok)).body;
  const fila = (b, num) => b.jornadas.find(x => x.num === num);

  console.log('Cálculo del día');
  await ok('el supervisor solo ve a su gente', async () => { const b = await jor(tokSup); assert.deepEqual(b.personas.map(p => p.num), ['1', '2']); });
  await ok('el administrador ve a toda la empresa', async () => { const b = await jor(tokAdm); assert.equal(b.personas.length, 5); });
  await ok('Ana: entrada, comida, salida y tiempo efectivo', async () => {
    const a = fila(await jor(tokAdm), '1');
    assert.equal(a.ent, 483); assert.equal(a.sc, 722); assert.equal(a.rc, 781); assert.equal(a.sal, 1025);
    assert.equal(a.comida, 59); assert.equal(a.bruto, 542); assert.equal(a.efectivo, 483); assert.equal(a.ord, 480); assert.equal(a.extra, 3);
    assert.ok(!a.inc.some(i => i.k === 'bad' || i.k === 'warn'), JSON.stringify(a.inc));
  });
  await ok('Beto: retardo, comida excedida, fuera de zona y dispositivo compartido', async () => {
    const b = fila(await jor(tokAdm), '2'), t = b.inc.map(i => i.t).join('|');
    assert.match(t, /Retardo 25 min/); assert.match(t, /Comida excedida \+10 min/); assert.match(t, /Fuera de zona \(210 m\)/); assert.match(t, /Dispositivo compartido/);
  });
  await ok('Carlos no marcó salida', async () => { const c = fila(await jor(tokAdm), '3'); assert.equal(c.efectivo, null); assert.ok(c.inc.some(i => i.t === 'Sin marca de salida' && i.k === 'bad')); });
  await ok('Dani: jornada nocturna que cruza la medianoche y comida dentro', async () => {
    const d = fila(await jor(tokAdm), '4'); assert.equal(d.ent, 1320); assert.equal(d.sal, 1800); assert.equal(d.efectivo, 480); assert.equal(d.jd, 420); assert.equal(d.extra, 60);
  });
  await ok('Eva no marcó nada en día laborable: falta', async () => { const e = fila(await jor(tokAdm), '5'); assert.equal(e.falta, true); assert.equal(e.inc[0].t, 'Falta'); });
  await ok('el domingo no cuenta como falta y un día futuro tampoco', async () => {
    const b = await jor(tokAdm, `?desde=${dia(6)}&hasta=${dia(6)}`); assert.equal(b.jornadas.length, 0);
    const fut = await jor(tokAdm, `?desde=${dia(40)}&hasta=${dia(40)}`); assert.equal(fut.jornadas.length, 0);
  });
  await ok('los rangos muy largos se rechazan', async () => { assert.equal((await j('GET', `/panel/jornadas?desde=${D0}&hasta=${dia(60)}`, null, tokAdm)).status, 400); });
  await ok('sin sesión no hay datos', async () => { assert.equal((await j('GET', '/panel/jornadas' + rq)).status, 401); });
  await ok('otra empresa no ve estos datos', async () => { const b = await jor(tokY); assert.deepEqual(b.personas.map(p => p.num), ['9']); assert.equal(b.jornadas.filter(x => x.nombre !== 'Zeta Otra').length, 0); });

  await ok('reingreso autorizado: se suman las dos comidas y no se cuenta el tiempo que estuvo fuera', async () => {
    await dia1('5', D1, '08:00', '12:00', '12:30', '14:00'); await dia1('5', D1, '15:00', '17:00', '17:30', '19:00', { bandera: 'reingreso_autorizado' });
    const e = fila(await jor(tokAdm, `?desde=${D1}&hasta=${D1}`), '5');
    assert.equal(e.interrupciones, 60); assert.equal(e.comida, 60); assert.equal(e.bruto, 600); assert.equal(e.efectivo, 540); assert.ok(e.inc.some(i => i.t === 'Reingreso autorizado'));
  });

  console.log('Semana y límites');
  await marca('1', 'ENTRADA', D1, '08:00'); await marca('1', 'SALIDA', D1, '21:30');
  await ok('la semana suma, calcula extra y avisa si pasa los topes de ley', async () => {
    const s = (await j('GET', '/panel/semana?fecha=' + D0, null, tokAdm)).body, a = s.personas.find(x => x.num === '1');
    assert.equal(s.desde, D0); assert.equal(a.n, 2); assert.equal(a.lim, 2760);
    assert.ok(a.al.some(x => /Extra de .* en el día/.test(x.t)) || a.extra > 0, JSON.stringify(a));
    const d1 = fila((await jor(tokAdm, `?desde=${D1}&hasta=${D1}`)), '1');
    assert.ok(d1.inc.some(i => i.k === 'bad' && i.l === 'Ley'), JSON.stringify(d1.inc)); // 13.5 h: más de 12 h y más de 4 h extra
  });

  console.log('Ajustes');
  let idAj;
  await ok('el motivo es obligatorio', async () => { assert.equal((await j('POST', '/panel/ajuste', { num: '2', fecha: D0, campo: 'ent', hora: '08:00', motivo: '' }, tokSup)).status, 400); });
  await ok('un supervisor no ajusta a gente de otro equipo', async () => { assert.equal((await j('POST', '/panel/ajuste', { num: '3', fecha: D0, campo: 'sal', hora: '17:00', motivo: 'Confirmado por almacén' }, tokSup)).status, 404); });
  await ok('no se ajusta un día futuro', async () => { assert.equal((await j('POST', '/panel/ajuste', { num: '2', fecha: dia(40), campo: 'ent', hora: '08:00', motivo: 'Confirmado por almacén' }, tokSup)).status, 400); });
  await ok('registra el ajuste como pendiente y no cambia el cálculo', async () => {
    const md = (await j('GET', `/panel/marcas-dia?num=2&fecha=${D0}`, null, tokSup)).body.marcas; assert.equal(md.length, 4); assert.equal(md[0].etiqueta, 'Entrada');
    const r = await j('POST', '/panel/ajuste', { num: '2', fecha: D0, marca_id: md[0].id, hora: '08:00', motivo: 'Sin señal GPS al llegar; el jefe confirmó 08:00' }, tokSup);
    assert.equal(r.body.ok, true); idAj = r.body.id;
    const b = fila(await jor(tokSup, rq + '&ajustes=1'), '2'); assert.equal(b.ent, 505); assert.ok(b.ajustes.some(a => a.estado === 'pendiente'));
  });
  await ok('el supervisor aprueba el ajuste de su gente y el cálculo lo usa solo si se pide', async () => {
    assert.equal((await j('POST', '/panel/ajuste/resolver', { id: idAj, accion: 'aprobar' }, tokSup)).body.ok, true);
    assert.equal(fila(await jor(tokSup), '2').ent, 505); // el original no se toca
    const b = fila(await jor(tokSup, rq + '&ajustes=1'), '2'); assert.equal(b.ent, 480); assert.equal(b.ajustada, true); assert.ok(!b.inc.some(i => /Retardo/.test(i.t)));
  });
  await ok('no se resuelve dos veces', async () => { assert.equal((await j('POST', '/panel/ajuste/resolver', { id: idAj, accion: 'rechazar' }, tokAdm)).status, 409); });
  await ok('el administrador aprueba el ajuste de cualquier persona y puede rechazar', async () => {
    const a = await j('POST', '/panel/ajuste', { num: '3', fecha: D0, campo: 'sal', hora: '17:05', motivo: 'El encargado confirmó que salió a las 17:05' }, tokAdm);
    assert.equal((await j('POST', '/panel/ajuste/resolver', { id: a.body.id, accion: 'aprobar' }, tokAdm)).body.ok, true);
    const c = fila(await jor(tokAdm, rq + '&ajustes=1'), '3'); assert.equal(c.sal, 1025); assert.equal(c.efectivo, 545); // sin comida marcada
    const r = await j('POST', '/panel/ajuste', { num: '3', fecha: D0, campo: 'ent', hora: '07:00', motivo: 'Prueba de rechazo' }, tokAdm);
    await j('POST', '/panel/ajuste/resolver', { id: r.body.id, accion: 'rechazar' }, tokAdm);
    assert.equal(fila(await jor(tokAdm, rq + '&ajustes=1'), '3').ent, 480);
  });
  await ok('una falta se justifica con una incidencia aprobada', async () => {
    const a = await j('POST', '/panel/ajuste', { num: '5', fecha: D0, campo: 'inc', texto: 'Permiso con goce autorizado', motivo: 'Permiso por escrito de la gerencia' }, tokAdm);
    await j('POST', '/panel/ajuste/resolver', { id: a.body.id, accion: 'aprobar' }, tokAdm);
    const e = fila(await jor(tokAdm, rq), '5'); assert.equal(e.inc[0].t, 'Falta justificada');
  });
  await ok('la lista de ajustes muestra el valor original', async () => {
    const l = (await j('GET', '/panel/ajustes', null, tokSup)).body.ajustes; assert.equal(l.length, 1); assert.equal(l[0].original, 505); assert.equal(l[0].valor_min, 480);
    assert.ok((await j('GET', '/panel/ajustes', null, tokAdm)).body.ajustes.length >= 4);
  });

  await ok('con dos ciclos se elige cuál marca corregir; las marcas de otro equipo no se ven', async () => {
    const md = (await j('GET', `/panel/marcas-dia?num=5&fecha=${D1}`, null, tokAdm)).body.marcas;
    assert.deepEqual(md.map(m => m.etiqueta), ['1.ª Entrada', '1.ª Salida a comida', '1.ª Regreso de comida', '1.ª Salida', '2.ª Entrada', '2.ª Salida a comida', '2.ª Regreso de comida', '2.ª Salida'].map(x => x.replace(/^1\.ª /, '2.ª ').replace(/^2\.ª /, '2.ª ')).map((x, i) => (i < 4 ? '1.ª ' : '2.ª ') + x.replace(/^\d\.ª /, '')));
    assert.equal((await j('GET', `/panel/marcas-dia?num=5&fecha=${D1}`, null, tokSup)).status, 404);
    const seg = md.find(m => m.etiqueta === '2.ª Entrada');
    const a = await j('POST', '/panel/ajuste', { num: '5', fecha: D1, marca_id: seg.id, hora: '15:10', motivo: 'Regresó a las 15:10 según el jefe de turno' }, tokAdm); assert.equal(a.body.ok, true);
    await j('POST', '/panel/ajuste/resolver', { id: a.body.id, accion: 'aprobar' }, tokAdm);
    const sin = fila(await jor(tokAdm, `?desde=${D1}&hasta=${D1}`), '5'), con = fila(await jor(tokAdm, `?desde=${D1}&hasta=${D1}&ajustes=1`), '5');
    assert.equal(sin.interrupciones, 60); assert.equal(con.interrupciones, 70); assert.equal(con.efectivo, 530); assert.equal(con.ent, 480); // la primera entrada no cambió
    const l = (await j('GET', '/panel/ajustes', null, tokAdm)).body.ajustes.find(x => x.id === a.body.id); assert.equal(l.etiqueta, '2.ª Entrada'); assert.equal(l.original, 900); assert.equal(l.accion, 'corregir');
  });
  await ok('una marca ajena no se puede corregir', async () => {
    const md = (await j('GET', `/panel/marcas-dia?num=1&fecha=${D0}`, null, tokAdm)).body.marcas;
    assert.equal((await j('POST', '/panel/ajuste', { num: '2', fecha: D0, marca_id: md[0].id, hora: '08:00', motivo: 'Marca de otra persona' }, tokAdm)).status, 404);
  });
  await ok('agregar una marca que faltó (salida) queda como faltante', async () => {
    const a = await j('POST', '/panel/ajuste', { num: '3', fecha: D0, campo: 'sal', hora: '17:10', motivo: 'Salió a las 17:10 según el encargado' }, tokAdm);
    const l = (await j('GET', '/panel/ajustes', null, tokAdm)).body.ajustes.find(x => x.id === a.body.id); assert.equal(l.etiqueta, 'Salida (faltaba)'); assert.equal(l.accion, 'agregar'); assert.equal(l.original, null);
    await j('POST', '/panel/ajuste/resolver', { id: a.body.id, accion: 'rechazar' }, tokAdm);
  });

  console.log('Reglas');
  await ok('todos ven las reglas; solo el administrador las cambia', async () => {
    const s = (await j('GET', '/panel/reglas', null, tokSup)).body; assert.equal(s.editable, false); assert.equal(s.reglas.tol, 10); assert.equal(s.reglas.anio, '2027');
    assert.equal((await j('POST', '/panel/reglas', s.reglas, tokSup)).status, 403);
    assert.equal((await j('GET', '/panel/reglas', null, tokAdm)).body.editable, true);
  });
  await ok('valores absurdos se rechazan', async () => {
    const base = { anio: '2027', tipo: 'diurna', cMin: 30, cMax: 60, tol: 10, radio: 150 };
    for (const mal of [{ cMax: 10 }, { tol: -1 }, { radio: 1 }, { anio: '1999' }, { tipo: 'rara' }]) assert.equal((await j('POST', '/panel/reglas', { ...base, ...mal }, tokAdm)).status, 400);
  });
  await ok('al cambiar la tolerancia se recalcula y queda en la bitácora', async () => {
    assert.equal((await j('POST', '/panel/reglas', { anio: '2027', tipo: 'diurna', cMin: 30, cMax: 60, tol: 30, radio: 150 }, tokAdm)).body.ok, true);
    assert.ok(!fila(await jor(tokAdm), '2').inc.some(i => /Retardo/.test(i.t)));
    const bit = (await j('GET', '/panel/bitacora', null, tokAdm)).body.filas; assert.ok(bit.some(f => /Cambió las reglas: tol 10 → 30/.test(f.que)), JSON.stringify(bit.slice(0, 3)));
  });

  console.log('Bitácora y descarga');
  await ok('el supervisor ve solo lo suyo y el administrador ve todo', async () => {
    const s = (await j('GET', '/panel/bitacora', null, tokSup)).body.filas, a = (await j('GET', '/panel/bitacora', null, tokAdm)).body.filas;
    assert.ok(s.length > 0 && s.every(f => f.quien === 'sup@x.mx'), JSON.stringify(s)); assert.ok(a.some(f => f.quien === 'sup@x.mx') && a.some(f => f.quien === 'adm@x.mx'));
    assert.ok(a.some(f => /Registró un ajuste/.test(f.que)) && a.some(f => /Aprobó un ajuste/.test(f.que)));
  });
  await ok('el CSV de asistencia trae lo que piden las disposiciones y respeta el alcance', async () => {
    const r = await j('GET', `/panel/asistencia.csv?desde=${D0}&hasta=${D0}&ajustes=1`, null, tokSup);
    assert.equal(r.status, 200); assert.ok(r.body.startsWith('\ufeff')); assert.match(r.body, /Razón social,RFC,Número,Nombre,CURP,Puesto,Fecha,Hora de inicio/);
    assert.match(r.body, /Empresa X,EXX000101AA0,1,Ana Ramírez/); assert.ok(!/Carlos/.test(r.body)); assert.match(r.body, /Beto Salas.*08:00/);
    assert.match(r.body, /entrada 08:00 \(aprobado\)/);
  });
  await ok('la descarga queda registrada', async () => { const a = (await j('GET', '/panel/bitacora', null, tokAdm)).body.filas; assert.ok(a.some(f => /Descargó asistencia/.test(f.que))); });

  console.log('Consola de Advantage');
  const tokC = await entrar('ADVANTAGE', 'advantage', 'c@adv.mx');
  await ok('Advantage ve cualquier empresa con el mismo módulo', async () => {
    const r = await j('GET', '/consola/e/X/jornadas' + rq, null, tokC); assert.equal(r.body.personas.length, 5);
    assert.equal((await j('GET', '/consola/e/Y/jornadas' + rq, null, tokC)).body.personas.length, 1);
    assert.equal((await j('GET', '/consola/e/NOEXISTE/jornadas' + rq, null, tokC)).status, 404);
    assert.equal((await j('GET', '/consola/e/X/semana?fecha=' + D0, null, tokC)).body.ok, true);
    assert.equal((await j('GET', '/consola/e/X/ajustes', null, tokC)).body.ok, true);
    assert.equal((await j('GET', '/consola/e/X/bitacora', null, tokC)).body.ok, true);
  });
  await ok('si el Excel trae tolerancia y comida máxima, esos son los valores iniciales de las reglas', async () => {
    const r = (await j('GET', '/consola/e/Y/reglas', null, tokC)).body.reglas; assert.equal(r.tol, 20); assert.equal(r.cMax, 45); assert.equal(r.cMin, 30);
  });
  await ok('Advantage puede cambiar reglas y ajustes de cualquier empresa', async () => {
    assert.equal((await j('POST', '/consola/e/X/reglas', { anio: '2027', tipo: 'diurna', cMin: 30, cMax: 60, tol: 15, radio: 150 }, tokC)).body.ok, true);
    const a = await j('POST', '/consola/e/X/ajuste', { num: '1', fecha: D0, campo: 'sal', hora: '17:00', motivo: 'Corrección pedida por la empresa' }, tokC); assert.equal(a.body.ok, true);
  });
  await ok('un administrador de empresa no entra a la consola', async () => { assert.equal((await j('GET', '/consola/e/X/jornadas' + rq, null, tokAdm)).status, 403); });
  await ok('la consola resume cómo va hoy cada empresa', async () => {
    const r = (await j('GET', '/consola/resumen-hoy', null, tokC)).body; assert.equal(r.ok, true); assert.equal(r.empresas.X.activos, 5); assert.equal(r.empresas.Y.activos, 1); assert.equal(r.empresas.X.presentes, 0);
  });
  await ok('Advantage descarga el CSV de la empresa', async () => { const r = await j('GET', `/consola/e/X/asistencia.csv?desde=${D0}&hasta=${D0}`, null, tokC); assert.equal(r.status, 200); assert.match(r.body, /Carlos/); });

  console.log(`\n${n - fallos}/${n} pruebas correctas`);
  srv.close(); await pool.end(); process.exit(fallos ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
