// Pruebas de roles, consola, Excel y reglas nuevas contra un Postgres real. Uso: DATABASE_URL=... node panel.test.js
// ATENCIÓN: borra todo lo que haya en esa base.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const ExcelJS = require('exceljs');
const { Pool } = require('pg');
const { createApp } = require('./app');

const TOKEN = 'token-de-prueba';
let fallos = 0, n = 0;
async function ok(nombre, f) { n++; try { await f(); console.log('  ✓', nombre); } catch (e) { fallos++; console.log('  ✗', nombre, '\n   ', e.message); } }

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query('drop schema public cascade; create schema public;');
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  const app = createApp({ pool, adminToken: TOKEN, allowedOrigin: '*', defaultEmpresa: 'X', paginaUrl: 'https://pagina.test/checador-web/' });
  const srv = app.listen(0);
  const base = 'http://127.0.0.1:' + srv.address().port;

  const j = async (metodo, ruta, cuerpo, tok) => {
    const r = await fetch(base + ruta, { method: metodo, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    let b; try { b = await r.json(); } catch (e) { b = null; }
    return { status: r.status, body: b };
  };
  const adm = (ruta, cuerpo) => j('POST', '/admin' + ruta, cuerpo, TOKEN);
  const api = async o => (await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(o) })).json();
  const login = async (empresa, correo, clave) => j('POST', '/panel/login', { empresa, correo, clave });
  const b64 = f => fs.readFileSync(f).toString('base64');
  const DEMO = path.join(__dirname, 'plantilla-DEMO1.xlsx');
  const gps = { lat: 25.6866, lng: -100.3161, precision: 20 };

  async function variante(mod) { // copia la plantilla demo y la cambia
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(DEMO);
    mod(wb); return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
  }

  console.log('Acceso de Advantage');
  let tokA, claveA;
  await ok('la clave de administrador del servidor crea el primer acceso de Advantage', async () => {
    const r = await adm('/usuario', { rol: 'advantage', correo: 'Jorge@Advantage.mx', nombre: 'Jorge' });
    assert.equal(r.body.ok, true); assert.match(r.body.clave, /^[a-z2-9]{4}-[a-z2-9]{4}$/); claveA = r.body.clave;
  });
  await ok('contraseña incorrecta no entra', async () => { const r = await login('ADVANTAGE', 'jorge@advantage.mx', 'nada'); assert.equal(r.status, 401); });
  await ok('entra con la temporal aunque la escriba en mayúsculas y sin guion', async () => {
    const r = await login('advantage', 'JORGE@advantage.mx', claveA.replace('-', '').toUpperCase());
    assert.equal(r.body.ok, true); assert.equal(r.body.usuario.debe_cambiar, true); tokA = r.body.token;
  });
  await ok('antes de cambiar la contraseña no puede usar la consola', async () => { const r = await j('GET', '/consola/empresas', null, tokA); assert.equal(r.status, 403); assert.equal(r.body.codigo, 'CAMBIAR_CLAVE'); });
  await ok('la contraseña nueva debe ser razonable', async () => {
    assert.equal((await j('POST', '/panel/cambiar-clave', { actual: claveA, nueva: 'corta1' }, tokA)).status, 400);
    assert.equal((await j('POST', '/panel/cambiar-clave', { actual: claveA, nueva: 'sololetrasaqui' }, tokA)).status, 400);
    assert.equal((await j('POST', '/panel/cambiar-clave', { actual: 'incorrecta', nueva: 'Buena2027clave' }, tokA)).status, 401);
  });
  await ok('cambia la contraseña y ya puede usar la consola', async () => {
    assert.equal((await j('POST', '/panel/cambiar-clave', { actual: claveA, nueva: 'Buena2027clave' }, tokA)).body.ok, true);
    assert.equal((await j('GET', '/consola/empresas', null, tokA)).status, 200);
  });
  await ok('sin sesión no hay acceso', async () => { assert.equal((await j('GET', '/consola/empresas')).status, 401); assert.equal((await j('GET', '/consola/empresas', null, 'inventado')).status, 401); });
  await ok('5 contraseñas malas bloquean el acceso 15 minutos', async () => {
    await adm('/usuario', { rol: 'advantage', correo: 'otro@advantage.mx', nombre: 'Otro' });
    for (let i = 0; i < 5; i++) await login('ADVANTAGE', 'otro@advantage.mx', 'mala' + i);
    assert.equal((await login('ADVANTAGE', 'otro@advantage.mx', 'lo-que-sea')).status, 423);
  });
  await ok('la sesión se cierra tras 30 minutos sin uso', async () => {
    const r = await login('ADVANTAGE', 'jorge@advantage.mx', 'Buena2027clave'); const t = r.body.token;
    assert.equal((await j('GET', '/panel/yo', null, t)).status, 200);
    await pool.query("update sesiones set ultima = now() - interval '31 minutes'");
    assert.equal((await j('GET', '/panel/yo', null, t)).status, 401);
  });
  tokA = (await login('ADVANTAGE', 'jorge@advantage.mx', 'Buena2027clave')).body.token;

  console.log('Revisión del Excel');
  let revision;
  await ok('la plantilla de demostración se revisa sin problemas', async () => {
    const r = await j('POST', '/consola/revisar', { archivo: b64(DEMO) }, tokA); revision = r.body;
    assert.equal(r.body.ok, true); assert.equal(r.body.bloqueado, false); assert.equal(r.body.existe, false);
    assert.equal(r.body.conteos.empleados_listos, 5); assert.equal(r.body.conteos.administradores, 2); assert.equal(r.body.conteos.supervisores, 1);
    assert.equal(r.body.errores_filas.length, 0); assert.match(r.body.codigo, /^[A-Z0-9]{3,12}$/);
  });
  await ok('la plantilla en blanco explica qué falta, en español', async () => {
    const r = await j('POST', '/consola/revisar', { archivo: b64(path.join(__dirname, 'plantilla-alta-empresa.xlsx')) }, tokA);
    assert.equal(r.body.bloqueado, true); assert.ok(r.body.errores_globales.length >= 3); assert.ok(r.body.errores_globales.every(e => /[a-záéíóú]/.test(e.mensaje)));
  });
  await ok('un archivo que no es Excel se rechaza con un mensaje claro', async () => {
    const r = await j('POST', '/consola/revisar', { archivo: Buffer.from('hola').toString('base64') }, tokA);
    assert.equal(r.body.bloqueado, true); assert.match(JSON.stringify(r.body.errores), /No pude abrir/);
  });
  await ok('detecta CURP repetida, CURP mala, nombre faltante y correo inválido', async () => {
    const a = await variante(wb => {
      const e = wb.getWorksheet('Empleados'); e.getRow(7).getCell(4).value = e.getRow(6).getCell(4).value; // CURP repetida
      e.getRow(8).getCell(4).value = 'ABC'; e.getRow(9).getCell(2).value = '';
      wb.getWorksheet('Supervisores').getRow(8).getCell(2).value = 'no-es-correo';
    });
    const r = (await j('POST', '/consola/revisar', { archivo: a }, tokA)).body;
    const m = r.errores_filas.map(e => e.hoja + e.fila + ':' + e.mensaje).join(' | ');
    assert.match(m, /Empleados7.*ya aparece en la fila 6/); assert.match(m, /Empleados8.*formato válido/); assert.match(m, /Empleados9.*Falta el nombre/); assert.match(m, /Supervisores8.*no parece válido/);
    assert.equal(r.conteos.empleados_listos, 2);
  });
  await ok('pide el nivel de cada supervisor y al menos un administrador', async () => {
    const a = await variante(wb => { const s = wb.getWorksheet('Supervisores'); s.getRow(6).getCell(6).value = 'Supervisor de equipo'; s.getRow(7).getCell(6).value = 'Supervisor de equipo'; });
    const r = (await j('POST', '/consola/revisar', { archivo: a }, tokA)).body;
    assert.equal(r.bloqueado, true); assert.match(JSON.stringify(r.errores_globales), /al menos una persona con nivel Administrador/);
  });

  console.log('Crear la empresa');
  let alta, COD;
  await ok('con filas malas exige confirmar que se omitan', async () => {
    const a = await variante(wb => { wb.getWorksheet('Empleados').getRow(9).getCell(2).value = ''; });
    const r = await j('POST', '/consola/aplicar', { archivo: a, codigo: 'PRUEBA9' }, tokA); assert.equal(r.status, 409);
    assert.equal((await pool.query("select count(*)::int as n from empresas where id = 'PRUEBA9'")).rows[0].n, 0);
  });
  await ok('crea la empresa, las sedes, los turnos, los empleados y los accesos', async () => {
    const r = await j('POST', '/consola/aplicar', { archivo: b64(DEMO), codigo: revision.codigo }, tokA); alta = r.body; COD = alta.codigo;
    assert.equal(alta.ok, true); assert.equal(alta.resumen.empleados_nuevos, 5); assert.equal(alta.accesos.length, 3); assert.ok(alta.accesos.every(a => /^[a-z2-9]{4}-[a-z2-9]{4}$/.test(a.clave)));
    assert.equal(alta.enlace, 'https://pagina.test/checador-web/?e=' + COD); assert.match(alta.qr, /^<svg/);
    assert.equal((await pool.query('select count(*)::int as n from sedes where empresa_id = $1', [COD])).rows[0].n, 1);
    assert.equal((await pool.query('select count(*)::int as n from turnos where empresa_id = $1', [COD])).rows[0].n, 2);
  });
  await ok('los empleados nacen sin PIN (lo generan los supervisores)', async () => {
    assert.equal((await pool.query('select count(*)::int as n from empleados where empresa_id = $1 and pin_hash is not null', [COD])).rows[0].n, 0);
    assert.equal((await api({ accion: 'estado', empresa: COD, num: '1001', pin: '123456' })).codigo, 'CREDENCIALES');
  });
  await ok('la empresa usa el aviso de privacidad y la zona horaria del Excel', async () => {
    const e = (await pool.query('select * from empresas where id = $1', [COD])).rows[0];
    assert.equal(e.zona_horaria, 'America/Monterrey'); assert.match(e.aviso_texto, /Aviso de privacidad de prueba/); assert.equal(e.es_prueba, false);
  });

  console.log('Permisos');
  const acc = Object.fromEntries(alta.accesos.map(a => [a.correo, a.clave]));
  let tokL, tokC, tokJ;
  const entrar = async (correo) => {
    const r = await login(COD, correo, acc[correo]); assert.equal(r.body.ok, true);
    await j('POST', '/panel/cambiar-clave', { actual: acc[correo], nueva: 'Nueva2027' + correo.length }, r.body.token);
    return r.body.token;
  };
  await ok('el administrador y el supervisor entran con su temporal y eligen su contraseña', async () => {
    tokL = await entrar('laura.mendez@demo.mx'); tokC = await entrar('carlos.diaz@demo.mx'); tokJ = await entrar('jorge.rivas@demo.mx');
    assert.equal((await j('GET', '/panel/yo', null, tokC)).body.usuario.rol, 'supervisor');
  });
  await ok('el mismo correo no entra a otra empresa', async () => { assert.equal((await login('OTRA1', 'laura.mendez@demo.mx', 'Nueva2027' + 'laura.mendez@demo.mx'.length)).status, 401); });
  await ok('ni el administrador ni el supervisor usan la consola de Advantage', async () => {
    for (const t of [tokL, tokC]) { const r = await j('GET', '/consola/empresas', null, t); assert.equal(r.status, 403); assert.equal(r.body.codigo, 'PERMISO'); }
    assert.equal((await j('POST', '/consola/pin', { empresa: COD, num: '1001' }, tokC)).status, 403);
  });
  await ok('Advantage no entra al panel de equipo', async () => { assert.equal((await j('GET', '/panel/equipo', null, tokA)).status, 403); });
  await ok('el administrador ve a toda la empresa y el supervisor solo a su equipo', async () => {
    const a = (await j('GET', '/panel/equipo', null, tokL)).body, s = (await j('GET', '/panel/equipo', null, tokC)).body;
    assert.equal(a.total, 5); assert.deepEqual(s.gente.map(x => x.num).sort(), ['1001', '1002', '1005']);
  });
  await ok('los PIN los genera el supervisor, solo para su equipo', async () => {
    const r = await j('POST', '/panel/pin', { num: '1001' }, tokC); assert.equal(r.body.ok, true); assert.match(r.body.pin, /^\d{6}$/); global.PIN1 = r.body.pin;
    assert.equal((await j('POST', '/panel/pin', { num: '1003' }, tokC)).status, 404); // no es de su equipo
    assert.equal((await j('POST', '/panel/pin', { num: '9999' }, tokC)).status, 404);
  });
  await ok('nadie restablece su propio PIN ni el de un administrador (si es supervisor)', async () => {
    await pool.query("update usuarios_panel set num = '1003' where correo = 'laura.mendez@demo.mx'");
    await pool.query("update usuarios_panel set num = '1002' where correo = 'jorge.rivas@demo.mx'");
    const propio = await j('POST', '/panel/pin', { num: '1003' }, tokL); assert.equal(propio.status, 403); assert.match(propio.body.mensaje, /propio PIN/);
    const adminPin = await j('POST', '/panel/pin', { num: '1002' }, tokC); assert.equal(adminPin.status, 403);
    assert.equal((await j('POST', '/panel/pin', { num: '1002' }, tokL)).status, 200); // otro administrador sí puede
  });
  await ok('la bitácora guarda quién generó cada PIN', async () => {
    const b = (await pool.query("select actor from bitacora where tipo = 'PIN_GENERADO' and detalle = '1001'")).rows;
    assert.equal(b.length, 1); assert.match(b[0].actor, /carlos.diaz@demo.mx \(supervisor\)/);
  });
  await ok('no hay filtración entre empresas', async () => {
    await adm('/empresa', { id: 'EMP2', razon_social: 'Otra empresa' });
    const u = (await adm('/usuario', { rol: 'admin', empresa: 'EMP2', correo: 'admin@otra.mx', nombre: 'Admin Otra' })).body;
    const t = (await login('EMP2', 'admin@otra.mx', u.clave)).body.token; await j('POST', '/panel/cambiar-clave', { actual: u.clave, nueva: 'Otra2027clave' }, t);
    assert.equal((await j('GET', '/panel/equipo', null, t)).body.total, 0);
    assert.equal((await j('POST', '/panel/pin', { num: '1001' }, t)).status, 404);
    assert.equal((await j('POST', '/panel/autorizar', { num: '1001', motivo: 'intento de otra empresa' }, t)).status, 404);
  });

  console.log('Una entrada por ciclo y autorización del supervisor');
  await adm('/empresa', { id: COD, min_entre_marcas_seg: 0 });
  const E = (num, pin) => ({ empresa: COD, num, pin });
  const marca = (tipo, idem) => api({ accion: 'marcar', ...E('1001', global.PIN1), tipo, idem, ...gps });
  await ok('el empleado acepta el aviso y marca entrada y salida', async () => {
    assert.equal((await api({ accion: 'aceptar', ...E('1001', global.PIN1) })).ok, true);
    assert.equal((await marca('ENTRADA', 'r1')).ok, true); assert.equal((await marca('SALIDA', 'r2')).ok, true);
  });
  await ok('tras la salida el empleado ya no ve el botón de entrada y se le explica por qué', async () => {
    const e = await api({ accion: 'estado', ...E('1001', global.PIN1) });
    assert.deepEqual(e.permitidas, []); assert.equal(e.jornada_cerrada, true);
  });
  await ok('marcar entrada justo después de la salida dice "jornada terminada", no "espera un poco"', async () => {
    await adm('/empresa', { id: COD, min_entre_marcas_seg: 600 });
    const r = await marca('ENTRADA', 'r2b'); assert.equal(r.codigo, 'REINGRESO'); assert.match(r.mensaje, /jornada de hoy ya terminó/);
    await adm('/empresa', { id: COD, min_entre_marcas_seg: 0 });
  });
  await ok('volver a entrar sin permiso se rechaza', async () => { const r = await marca('ENTRADA', 'r3'); assert.equal(r.ok, false); assert.equal(r.codigo, 'REINGRESO'); });
  await ok('volver a entrar unas horas después del mismo ciclo también exige permiso', async () => {
    await pool.query('alter table marcas disable trigger marcas_nomod');
    await pool.query("update marcas set ts = ts - interval '3 hours', jornada_fecha = jornada_fecha - 1 where num = '1001'");
    await pool.query('alter table marcas enable trigger marcas_nomod');
    assert.equal((await marca('ENTRADA', 'r3b')).codigo, 'REINGRESO');
  });
  await ok('el supervisor autoriza con motivo; no se puede autorizar dos veces seguidas', async () => {
    assert.equal((await j('POST', '/panel/autorizar', { num: '1001', motivo: '' }, tokC)).status, 400);
    assert.equal((await j('POST', '/panel/autorizar', { num: '1003', motivo: 'no es de su equipo' }, tokC)).status, 404);
    const r = await j('POST', '/panel/autorizar', { num: '1001', motivo: 'Salió por error a las 3 de la tarde' }, tokC); assert.equal(r.body.ok, true);
    assert.equal((await j('POST', '/panel/autorizar', { num: '1001', motivo: 'otra vez el mismo permiso' }, tokC)).status, 409);
  });
  await ok('con la autorización vuelve a entrar una sola vez y queda señalado', async () => {
    assert.deepEqual((await api({ accion: 'estado', ...E('1001', global.PIN1) })).permitidas, ['ENTRADA']); // con permiso sí se ofrece
    const r = await marca('ENTRADA', 'r4'); assert.equal(r.ok, true);
    assert.match((await pool.query("select bandera from marcas where idem = 'r4'")).rows[0].bandera, /reingreso_autorizado/);
    assert.equal((await marca('SALIDA', 'r5')).ok, true);
    assert.equal((await marca('ENTRADA', 'r6')).codigo, 'REINGRESO'); // el permiso era de un solo uso
    assert.equal((await pool.query("select count(*)::int as n from bitacora where tipo = 'AUTORIZACION_USADA'")).rows[0].n, 1);
  });
  await ok('una autorización vencida no sirve', async () => {
    await j('POST', '/panel/autorizar', { num: '1001', motivo: 'permiso que va a vencer' }, tokC);
    await pool.query("update autorizaciones set caduca = now() - interval '1 minute' where usada is null");
    assert.equal((await marca('ENTRADA', 'r7')).codigo, 'REINGRESO');
  });
  await ok('nadie se autoriza a sí mismo y el supervisor sin permiso de aprobar no autoriza', async () => {
    assert.equal((await j('POST', '/panel/autorizar', { num: '1003', motivo: 'me autorizo yo misma' }, tokL)).status, 403);
    await pool.query("update usuarios_panel set puede_aprobar = false where correo = 'carlos.diaz@demo.mx'");
    assert.equal((await j('POST', '/panel/autorizar', { num: '1002', motivo: 'sin permiso para aprobar' }, tokC)).status, 403);
  });
  await ok('el panel muestra las alertas del equipo y las marcas del día', async () => {
    const eq = (await j('GET', '/panel/equipo', null, tokL)).body.gente.find(x => x.num === '1001');
    assert.equal(eq.estado, 'Ya salió'); assert.equal(eq.ultima_marca.tipo, 'SALIDA');
    const hoy = (await pool.query("select (now() at time zone 'America/Monterrey')::date::text as h, ((now() at time zone 'America/Monterrey')::date - 3)::text as d")).rows[0];
    const m = (await j('GET', '/panel/marcas?desde=' + hoy.d + '&hasta=' + hoy.h, null, tokC)).body.marcas;
    assert.ok(m.length >= 3); assert.ok(m.every(x => ['1001', '1002', '1005'].includes(x.num))); assert.equal(m[0].ip, undefined); // el supervisor no ve IP
  });

  console.log('Celular compartido');
  await ok('si dos personas marcan desde el mismo celular queda señalado', async () => {
    const p5 = (await j('POST', '/panel/pin', { num: '1005' }, tokL)).body.pin;
    await api({ accion: 'aceptar', ...E('1005', p5) });
    await api({ accion: 'marcar', ...E('1001', global.PIN1), tipo: 'ENTRADA', idem: 'c1', ...gps, dispositivo_id: 'cel-compartido' }).catch(() => {});
    const r = await api({ accion: 'marcar', ...E('1005', p5), tipo: 'ENTRADA', idem: 'c2', ...gps, dispositivo_id: 'cel-compartido' });
    assert.equal(r.ok, true);
    await pool.query("insert into dispositivos (empresa_id, num, dispositivo_id) values ($1,'1001','cel-compartido') on conflict do nothing", [COD]);
    const r2 = await api({ accion: 'marcar', ...E('1005', p5), tipo: 'SALIDA_COMIDA', idem: 'c3', ...gps, dispositivo_id: 'cel-compartido' });
    assert.equal(r2.ok, true);
    const eq = (await j('GET', '/panel/equipo', null, tokL)).body.gente.find(x => x.num === '1005');
    assert.equal(eq.alertas.dispositivo_compartido, true);
  });

  console.log('Sedes y distancia');
  await ok('mide la distancia contra la sede de la persona', async () => {
    await adm('/empresa', { id: COD, medir_distancia: true });
    const p = (await j('POST', '/panel/pin', { num: '1002' }, tokL)).body.pin; await api({ accion: 'aceptar', ...E('1002', p) });
    const lejos = await api({ accion: 'marcar', ...E('1002', p), tipo: 'ENTRADA', idem: 'd1', lat: 25.75, lng: -100.3161, precision: 20 });
    assert.equal(lejos.ok, true); assert.equal(lejos.fuera_de_zona, true);
    const cerca = await api({ accion: 'marcar', ...E('1002', p), tipo: 'SALIDA_COMIDA', idem: 'd2', lat: 25.6867, lng: -100.3162, precision: 20 });
    assert.equal(cerca.fuera_de_zona, false);
  });

  console.log('Correcciones con el mismo Excel');
  await ok('un Excel corregido no duplica a nadie y deja el cambio en la bitácora', async () => {
    const a = await variante(wb => { wb.getWorksheet('Empleados').getRow(6).getCell(2).value = 'Ana Sofia María'; });
    const r = (await j('POST', '/consola/revisar', { archivo: a, codigo: COD }, tokA)).body;
    assert.equal(r.existe, true); assert.equal(r.conteos.nuevos, 0); assert.equal(r.conteos.con_cambios, 1); assert.equal(r.conteos.sin_ssin_cambios, undefined);
    const x = (await j('POST', '/consola/aplicar', { archivo: a, codigo: COD }, tokA)).body; assert.equal(x.ok, true); assert.equal(x.existia, true);
    assert.equal((await pool.query('select count(*)::int as n from empleados where empresa_id = $1', [COD])).rows[0].n, 5);
    assert.equal((await pool.query("select nombre from empleados where empresa_id = $1 and num = '1001'", [COD])).rows[0].nombre, 'Ana Sofia María');
    const b = (await pool.query("select detalle, actor from bitacora where tipo = 'EMPLEADO_CORREGIDO'")).rows; assert.equal(b.length, 1); assert.match(b[0].detalle, /nombre «?"?Ana Sofía"? → "Ana Sofia María"|nombre "Ana Sofía" → "Ana Sofia María"/);
    assert.ok(x.accesos.every(a => a.clave === null)); // nadie recibe otra contraseña
  });
  await ok('el PIN y el número de empleado no cambian al corregir', async () => {
    assert.equal((await api({ accion: 'estado', ...E('1001', global.PIN1) })).ok, true);
  });
  await ok('la CURP de otra persona no se puede asignar a un número nuevo', async () => {
    const a = await variante(wb => { const e = wb.getWorksheet('Empleados'); const f = e.getRow(11); const curp1001 = e.getRow(6).getCell(4).value; e.getRow(6).getCell(4).value = 'LOPE900101HNLPRS01'; [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 14].forEach((c, i) => f.getCell(c).value = ['1009', 'Nuevo', 'Repetido', curp1001, 'Puesto', 'Matriz Monterrey', 'Matutino 08:00-17:00', 'Diurna', 'Fuera', 'Domingo', 'Activo'][i]); });
    const r = (await j('POST', '/consola/revisar', { archivo: a, codigo: COD }, tokA)).body;
    assert.match(JSON.stringify(r.errores_filas), /ya está registrada con el número 1001/);
  });
  await ok('la base misma impide dos personas con la misma CURP', async () => {
    const r = await adm('/empleados', { empresa: COD, empleados: [{ num: '7777', nombre: 'X', apellidos: 'Y', curp: 'RACA900214MNLMNN08' }] });
    assert.equal(r.status, 409);
  });

  console.log('Accesos perdidos');
  await ok('Advantage restablece el acceso y la contraseña vieja deja de servir', async () => {
    const r = await j('POST', '/consola/acceso/restablecer', { empresa: COD, correo: 'carlos.diaz@demo.mx' }, tokA); assert.equal(r.body.ok, true);
    assert.equal((await j('GET', '/panel/yo', null, tokC)).status, 401); // sus sesiones se cerraron
    assert.equal((await login(COD, 'carlos.diaz@demo.mx', 'Nueva2027' + 'carlos.diaz@demo.mx'.length)).status, 401);
    const e = await login(COD, 'carlos.diaz@demo.mx', r.body.clave); assert.equal(e.body.usuario.debe_cambiar, true);
  });
  await ok('Advantage agrega a una persona nueva al panel', async () => {
    const r = await j('POST', '/consola/acceso/crear', { empresa: COD, nombre: 'Nueva Persona', correo: 'nueva@demo.mx', nivel: 'supervisor' }, tokA);
    assert.equal(r.body.nuevo, true); assert.ok(r.body.clave);
    assert.equal((await j('POST', '/consola/acceso/crear', { empresa: COD, nombre: 'X', correo: 'mal' }, tokA)).status, 400);
  });
  await ok('genera los PIN que faltan y muestra la lista una sola vez', async () => {
    const r = await j('POST', '/consola/pines-faltantes', { empresa: COD }, tokA);
    assert.equal(r.body.ok, true); assert.ok(r.body.pines.every(p => /^\d{6}$/.test(p.pin)));
    assert.equal((await j('POST', '/consola/pines-faltantes', { empresa: COD }, tokA)).body.pines.length, 0);
  });
  await ok('la consola muestra el enlace y las empresas', async () => {
    const d = (await j('GET', '/consola/empresa?id=' + COD, null, tokA)).body; assert.equal(d.enlace, 'https://pagina.test/checador-web/?e=' + COD); assert.ok(d.usuarios.length >= 4);
    assert.ok((await j('GET', '/consola/empresas', null, tokA)).body.empresas.some(e => e.id === COD));
  });
  await ok('la consola informa qué tan lleno está el servidor, solo a Advantage', async () => {
    const r = (await j('GET', '/consola/estado', null, tokA)).body;
    assert.equal(r.ok, true); assert.equal(r.medidas.length, 3); assert.ok(r.medidas.every(x => x.uso >= 0 && ['verde', 'amarillo', 'rojo'].includes(x.nivel)));
    assert.equal((await j('GET', '/consola/estado', null, tokL)).status, 403);
  });
  await ok('las páginas de la consola responden y no se pueden incrustar', async () => {
    const r = await fetch(base + '/consola'); assert.equal(r.status, 200); assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.match(await r.text(), /Consola Advantage/);
  });

  console.log('Descargas, altas, bajas y correcciones');
  await pool.query("update usuarios_panel set puede_aprobar = true where correo = 'carlos.diaz@demo.mx'");
  const tokC2 = (await login(COD, 'carlos.diaz@demo.mx', 'Nueva2027' + 'carlos.diaz@demo.mx'.length)).body;
  await ok('(el supervisor vuelve a entrar con su contraseña; su acceso se había restablecido antes)', async () => {
    const r = await j('POST', '/consola/acceso/restablecer', { empresa: COD, correo: 'carlos.diaz@demo.mx' }, tokA);
    const e = await login(COD, 'carlos.diaz@demo.mx', r.body.clave); global.tokC = e.body.token;
    assert.equal((await j('POST', '/panel/cambiar-clave', { actual: r.body.clave, nueva: 'Carlos2027ok' }, global.tokC)).body.ok, true);
  });
  const fetchCsv = async (ruta, tok) => { const r = await fetch(base + ruta, { headers: { Authorization: 'Bearer ' + tok } }); return { status: r.status, tipo: r.headers.get('content-type'), texto: await r.text() }; };
  const rango = '?desde=' + new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10) + '&hasta=' + new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  await ok('el administrador descarga las marcas de toda la empresa y el supervisor solo las de su equipo', async () => {
    const a = await fetchCsv('/panel/marcas.csv' + rango, tokL), s = await fetchCsv('/panel/marcas.csv' + rango, global.tokC);
    const crudo = Buffer.from(await (await fetch(base + '/panel/marcas.csv' + rango, { headers: { Authorization: 'Bearer ' + tokL } })).arrayBuffer()); assert.deepEqual([...crudo.slice(0, 3)], [0xEF, 0xBB, 0xBF]); // lleva la marca que hace que Excel lea bien los acentos
    assert.equal(a.status, 200); assert.match(a.tipo, /text\/csv/); assert.ok(a.texto.startsWith('Número,Nombre,'));
    assert.match(a.texto.split('\r\n')[0], /Dispositivo,IP/); assert.doesNotMatch(s.texto.split('\r\n')[0], /Dispositivo/);
    const nums = t => new Set(t.split('\r\n').slice(1).filter(Boolean).map(l => l.split(',')[0]));
    assert.ok(nums(a.texto).size >= nums(s.texto).size); assert.ok([...nums(s.texto)].every(n => ['1001', '1002', '1005'].includes(n)));
    assert.ok((await pool.query("select count(*)::int as n from bitacora where tipo = 'DESCARGA_MARCAS'")).rows[0].n >= 2);
  });
  await ok('la lista de personal se descarga en CSV, cada quien con su alcance', async () => {
    const a = await fetchCsv('/panel/empleados.csv', tokL), s = await fetchCsv('/panel/empleados.csv', global.tokC);
    assert.equal(a.texto.trim().split('\r\n').length - 1, 5); assert.equal(s.texto.trim().split('\r\n').length - 1, 3);
    assert.equal((await fetchCsv('/panel/empleados.csv', 'inventado')).status, 401);
  });
  await ok('una celda que empieza con = no se vuelve fórmula en Excel', async () => {
    await pool.query("update empleados set puesto = '=HYPERLINK(\"http://x\")' where empresa_id = $1 and num = '1001'", [COD]);
    const a = await fetchCsv('/panel/empleados.csv', tokL); assert.match(a.texto, /"'=HYPERLINK\(""http:\/\/x""\)"/);
    await pool.query("update empleados set puesto = 'Analista' where empresa_id = $1 and num = '1001'", [COD]);
  });
  let nuevoNum = '2001';
  await ok('el supervisor da de alta a alguien y queda en su equipo', async () => {
    const mal = await j('POST', '/panel/empleado/alta', { num: nuevoNum, nombre: 'Rosa', apellidos: 'Lara', curp: 'XXX' }, global.tokC); assert.equal(mal.status, 400);
    const r = await j('POST', '/panel/empleado/alta', { num: nuevoNum, nombre: 'Rosa', apellidos: 'Lara Soto', puesto: 'Auxiliar', supervisor: 'otro@demo.mx' }, global.tokC); assert.equal(r.body.ok, true);
    assert.equal((await pool.query('select supervisor from empleados where empresa_id = $1 and num = $2', [COD, nuevoNum])).rows[0].supervisor, 'carlos.diaz@demo.mx'); // el supervisor no reparte gente a otros
    assert.equal((await j('POST', '/panel/empleado/alta', { num: nuevoNum, nombre: 'Otra', apellidos: 'Persona' }, global.tokC)).status, 409); // el número no se repite
    assert.ok((await j('GET', '/panel/equipo', null, global.tokC)).body.gente.some(x => x.num === nuevoNum));
  });
  await ok('la CURP no se repite en la empresa', async () => {
    const r = await j('POST', '/panel/empleado/alta', { num: '2002', nombre: 'Copia', apellidos: 'Repetida', curp: 'RACA900214MNLMNN08' }, tokL); assert.equal(r.status, 409);
  });
  await ok('se corrige el nombre con bitácora (antes y después) y el número no cambia', async () => {
    const r = await j('POST', '/panel/empleado/corregir', { num: nuevoNum, nombre: 'Rosa María', apellidos: 'Lara Soto', num_nuevo: '9999' }, global.tokC); assert.equal(r.body.ok, true);
    assert.equal((await pool.query('select nombre from empleados where empresa_id = $1 and num = $2', [COD, nuevoNum])).rows[0].nombre, 'Rosa María');
    assert.equal((await pool.query('select count(*)::int as n from empleados where empresa_id = $1 and num = $2', [COD, '9999'])).rows[0].n, 0);
    const b = (await pool.query("select detalle, actor from bitacora where tipo = 'EMPLEADO_CORREGIDO' and detalle like $1", [nuevoNum + ':%'])).rows;
    assert.equal(b.length, 1); assert.match(b[0].detalle, /nombre "Rosa" → "Rosa María"/); assert.match(b[0].actor, /carlos.diaz/);
  });
  await ok('un supervisor no corrige a gente de otro equipo ni cambia supervisores; el administrador sí', async () => {
    assert.equal((await j('POST', '/panel/empleado/corregir', { num: '1003', nombre: 'X' }, global.tokC)).status, 404);
    await j('POST', '/panel/empleado/corregir', { num: nuevoNum, supervisor: 'laura.mendez@demo.mx' }, global.tokC);
    assert.equal((await pool.query('select supervisor from empleados where empresa_id = $1 and num = $2', [COD, nuevoNum])).rows[0].supervisor, 'carlos.diaz@demo.mx');
    assert.equal((await j('POST', '/panel/empleado/corregir', { num: nuevoNum, supervisor: 'laura.mendez@demo.mx' }, tokL)).body.ok, true);
    assert.equal((await j('POST', '/panel/empleado/corregir', { num: nuevoNum, supervisor: 'carlos.diaz@demo.mx' }, tokL)).body.ok, true);
  });
  await ok('PIN en lote: solo a quienes no tienen, cada uno con su alcance', async () => {
    const r = await j('POST', '/panel/pines-faltantes', {}, global.tokC);
    assert.ok(r.body.pines.some(p => p.num === nuevoNum)); assert.ok(r.body.pines.every(p => /^\d{6}$/.test(p.pin)));
    assert.equal((await j('POST', '/panel/pines-faltantes', {}, global.tokC)).body.pines.length, 0);
    const pin = r.body.pines.find(p => p.num === nuevoNum).pin;
    assert.equal((await api({ accion: 'estado', ...E(nuevoNum, pin) })).ok, true);
  });
  await ok('la baja impide marcar, conserva el historial y se puede reactivar', async () => {
    const pin = (await j('POST', '/panel/pin', { num: nuevoNum }, global.tokC)).body.pin;
    assert.equal((await j('POST', '/panel/empleado/estatus', { num: nuevoNum, estatus: 'baja', motivo: 'Renunció' }, global.tokC)).body.ok, true);
    const m = await api({ accion: 'estado', ...E(nuevoNum, pin) }); assert.equal(m.ok, false);
    assert.equal((await j('POST', '/panel/empleado/estatus', { num: nuevoNum, estatus: 'activo' }, global.tokC)).body.ok, true);
    assert.equal((await api({ accion: 'estado', ...E(nuevoNum, pin) })).ok, true);
  });
  await ok('nadie se da de baja a sí mismo, y el supervisor no da de baja a un administrador', async () => {
    await pool.query("update usuarios_panel set num = '1003' where correo = 'laura.mendez@demo.mx'");
    assert.equal((await j('POST', '/panel/empleado/estatus', { num: '1003', estatus: 'baja' }, tokL)).status, 403);
    await pool.query("update usuarios_panel set num = '1005' where correo = 'carlos.diaz@demo.mx'"); // Carlos también marca
    await pool.query("update usuarios_panel set num = '1002' where correo = 'jorge.rivas@demo.mx'");
    assert.equal((await j('POST', '/panel/empleado/estatus', { num: '1002', estatus: 'baja' }, global.tokC)).status, 403);
  });
  await ok('el catálogo de sedes y turnos alimenta los formularios', async () => {
    const r = (await j('GET', '/panel/catalogos', null, tokL)).body; assert.deepEqual(r.sedes, ['Matriz Monterrey']); assert.equal(r.turnos.length, 2); assert.ok(r.supervisores.length >= 3);
    assert.equal((await j('GET', '/panel/catalogos', null, global.tokC)).body.supervisores.length, 1);
  });

  console.log('\n' + (n - fallos) + ' de ' + n + ' pruebas pasaron' + (fallos ? ' · FALLARON ' + fallos : ''));
  srv.close(); await pool.end(); process.exit(fallos ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
