// Pruebas contra un Postgres real. Uso: DATABASE_URL=... node test/api.test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { Pool } = require('pg');
const { createApp } = require('./app');

const TOKEN = 'token-de-prueba';
let fallos = 0, n = 0;
async function ok(nombre, f) {
  n++;
  try { await f(); console.log('  ✓', nombre); }
  catch (e) { fallos++; console.log('  ✗', nombre, '\n   ', e.message); }
}

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query('drop schema public cascade; create schema public;');
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  const app = createApp({ pool, adminToken: TOKEN, allowedOrigin: '*', defaultEmpresa: 'DEMO1' });
  const srv = app.listen(0);
  const base = 'http://127.0.0.1:' + srv.address().port;

  const api = async (o) => (await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(o) })).json();
  const adm = async (ruta, o, tok = TOKEN, metodo = 'POST') => {
    const r = await fetch(base + '/admin' + ruta, { method: metodo, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: metodo === 'GET' ? undefined : JSON.stringify(o || {}) });
    return { status: r.status, body: r.headers.get('content-type').includes('json') ? await r.json() : await r.text() };
  };
  const gps = { lat: 25.6866, lng: -100.3161, precision: 20 };
  const cuenta = async (where = '1=1', vals = []) => Number((await pool.query('select count(*)::int as n from marcas where ' + where, vals)).rows[0].n);

  // Empresa y empleados de prueba (con el mismo flujo que usará el administrador)
  await adm('/empresa', { id: 'DEMO1', razon_social: 'Empresa Demo', min_entre_marcas_seg: 0, aviso_version: '2027-01', aviso_texto: 'Aviso de prueba' });
  const carga = await adm('/empleados', { empresa: 'DEMO1', empleados: [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008].map(i => ({ num: String(i), nombre: 'Persona', apellidos: 'N' + i })) });
  const PIN = {}; carga.body.pins_nuevos.forEach(p => PIN[p.num] = p.pin);
  const cred = (num) => ({ num, pin: PIN[num] });
  const marca = (num, tipo, idem, extra = {}) => api({ accion: 'marcar', ...cred(num), tipo, idem, ...gps, ...extra });
  const aceptar = (num) => api({ accion: 'aceptar', ...cred(num) });

  console.log('Administración');
  await ok('sin token no entra', async () => assert.equal((await adm('/empresa', {}, 'malo')).status, 401));
  await ok('la carga genera un PIN de 6 números por persona', async () => { assert.equal(carga.body.pins_nuevos.length, 8); assert.match(carga.body.pins_nuevos[0].pin, /^\d{6}$/); });
  await ok('volver a cargar no cambia los PIN', async () => { const r = await adm('/empleados', { empresa: 'DEMO1', empleados: [{ num: '1001', nombre: 'Persona', apellidos: 'N1001' }] }); assert.equal(r.body.pins_nuevos.length, 0); });

  console.log('Acceso');
  await ok('PIN incorrecto se rechaza', async () => { const r = await api({ accion: 'estado', num: '1001', pin: '000000' }); assert.equal(r.codigo, 'CREDENCIALES'); });
  await ok('usuario inexistente se rechaza', async () => { const r = await api({ accion: 'estado', num: '9', pin: '1' }); assert.equal(r.codigo, 'CREDENCIALES'); });
  await ok('empresa desconocida se rechaza', async () => { const r = await api({ accion: 'estado', empresa: 'NOEXISTE', ...cred('1001') }); assert.equal(r.codigo, 'EMPRESA'); });
  await ok('tras 5 fallos queda bloqueado aun con PIN correcto', async () => {
    for (let i = 0; i < 5; i++) await api({ accion: 'estado', num: '1008', pin: '999999' });
    assert.equal((await api({ accion: 'estado', ...cred('1008') })).codigo, 'BLOQUEADO');
  });
  await ok('restablecer PIN desbloquea y el PIN nuevo funciona', async () => {
    const r = await adm('/pin', { empresa: 'DEMO1', num: '1008', pin: '314159' });
    assert.equal(r.body.ok, true);
    const e = await api({ accion: 'estado', num: '1008', pin: '314159' }); assert.equal(e.ok, true);
  });

  console.log('Aviso de privacidad');
  await ok('sin aceptar el aviso no deja marcar', async () => { const r = await marca('1001', 'ENTRADA', 'a0'); assert.equal(r.codigo, 'AVISO_PENDIENTE'); });
  await ok('el estado pide el aviso y lo trae', async () => { const r = await api({ accion: 'estado', ...cred('1001') }); assert.equal(r.requiere_aviso, true); assert.equal(r.aviso_texto, 'Aviso de prueba'); });
  await ok('aceptar el aviso', async () => { const r = await aceptar('1001'); assert.equal(r.ok, true); assert.equal(r.requiere_aviso, false); });
  for (const i of ['1002', '1003', '1004', '1005', '1006', '1007']) await aceptar(i);

  console.log('Ubicación obligatoria');
  await ok('sin ubicación se rechaza', async () => { const r = await api({ accion: 'marcar', ...cred('1001'), tipo: 'ENTRADA', idem: 'u1' }); assert.equal(r.codigo, 'UBICACION'); });
  await ok('ubicación imprecisa se rechaza', async () => { const r = await marca('1001', 'ENTRADA', 'u2', { precision: 900 }); assert.equal(r.codigo, 'PRECISION'); });
  await ok('no se guardó nada', async () => assert.equal(await cuenta(), 0));

  console.log('Secuencia y duplicados');
  await ok('estado inicial solo permite ENTRADA', async () => { const r = await api({ accion: 'estado', ...cred('1001') }); assert.deepEqual(r.permitidas, ['ENTRADA']); assert.equal(r.marcas.length, 0); });
  await ok('no se puede SALIR sin entrada', async () => { const r = await marca('1001', 'SALIDA', 's0'); assert.equal(r.codigo, 'SECUENCIA'); });
  await ok('entrada válida', async () => { const r = await marca('1001', 'ENTRADA', 'e1'); assert.equal(r.ok, true); assert.equal(r.tipo_marcado, 'ENTRADA'); assert.equal(r.marcas.length, 1); });
  await ok('segunda ENTRADA con otro intento se rechaza', async () => { const r = await marca('1001', 'ENTRADA', 'e2'); assert.equal(r.ok, false); assert.equal(r.codigo, 'SECUENCIA'); });
  await ok('reintento con el mismo idem no duplica', async () => { const r = await marca('1001', 'ENTRADA', 'e1'); assert.equal(r.ok, true); assert.equal(r.repetida, true); assert.equal(await cuenta("num='1001'"), 1); });
  await ok('tras entrada se permite comida o salida', async () => { const r = await api({ accion: 'estado', ...cred('1001') }); assert.deepEqual(r.permitidas, ['SALIDA_COMIDA', 'SALIDA']); });
  await ok('comida y regreso en orden', async () => {
    assert.equal((await marca('1001', 'SALIDA_COMIDA', 'c1')).ok, true);
    assert.equal((await marca('1001', 'SALIDA_COMIDA', 'c2')).codigo, 'SECUENCIA');
    assert.equal((await marca('1001', 'REGRESO_COMIDA', 'c3')).ok, true);
  });
  await ok('la lista del día se ve igual al entrar y después de la salida', async () => {
    const r = await marca('1001', 'SALIDA', 'f1'); assert.equal(r.ok, true); assert.equal(r.marcas.length, 4);
    const e = await api({ accion: 'estado', ...cred('1001') }); assert.equal(e.marcas.length, 4); assert.deepEqual(e.permitidas, []); assert.equal(e.jornada_cerrada, true);
  });
  await ok('la hora es del servidor aunque el celular mande otra', async () => {
    const r = await marca('1002', 'ENTRADA', 'h1', { hora: '2001-01-01T00:00:00Z', ts: '2001-01-01T00:00:00Z' });
    assert.equal(r.ok, true);
    const { rows: [m] } = await pool.query("select extract(year from ts)::int as y from marcas where idem = 'h1'"); assert.ok(m.y >= 2026);
  });

  console.log('Tiempo mínimo entre marcas');
  await ok('dos marcas muy seguidas se rechazan', async () => {
    await adm('/empresa', { id: 'DEMO1', razon_social: 'Empresa Demo', min_entre_marcas_seg: 120 });
    const r = await marca('1003', 'ENTRADA', 'm1'); assert.equal(r.ok, true);
    const r2 = await marca('1003', 'SALIDA_COMIDA', 'm2'); assert.equal(r2.codigo, 'MUY_PRONTO');
    await adm('/empresa', { id: 'DEMO1', razon_social: 'Empresa Demo', min_entre_marcas_seg: 0 });
  });

  console.log('Simultáneas (concurrencia)');
  await ok('25 intentos distintos a la vez de ENTRADA guardan solo 1', async () => {
    const rs = await Promise.all(Array.from({ length: 25 }, (_, i) => marca('1004', 'ENTRADA', 'par-' + i)));
    assert.equal(rs.filter(r => r.ok && !r.repetida).length, 1);
    assert.equal(await cuenta("num='1004'"), 1);
  });
  await ok('25 envíos del MISMO intento guardan solo 1', async () => {
    const rs = await Promise.all(Array.from({ length: 25 }, () => marca('1005', 'ENTRADA', 'mismo')));
    assert.ok(rs.every(r => r.ok));
    assert.equal(await cuenta("num='1005'"), 1);
  });
  await ok('personas distintas no se estorban', async () => {
    const rs = await Promise.all(['1006', '1007'].map(x => marca(x, 'ENTRADA', 'p-' + x)));
    assert.ok(rs.every(r => r.ok));
  });

  console.log('Reingreso el mismo día');
  await ok('con reingreso en NO, la segunda entrada del día se rechaza', async () => {
    const r = await marca('1001', 'ENTRADA', 'r1'); assert.equal(r.ok, false); assert.equal(r.codigo, 'REINGRESO');
    assert.equal(await cuenta("num='1001'"), 4);
  });
  await ok('con reingreso en SI se permite y queda marcado', async () => {
    await adm('/empresa', { id: 'DEMO1', razon_social: 'Empresa Demo', permitir_reingreso: true });
    const r = await marca('1001', 'ENTRADA', 'r2'); assert.equal(r.ok, true);
    const { rows: [m] } = await pool.query("select bandera from marcas where idem = 'r2'"); assert.match(m.bandera, /reingreso_mismo_dia/);
    await adm('/empresa', { id: 'DEMO1', razon_social: 'Empresa Demo', permitir_reingreso: false });
  });

  console.log('Turnos largos y olvidos');
  await ok('turno nocturno: la salida 8 h después sigue en la misma jornada', async () => {
    await pool.query("insert into empleados (empresa_id, num, nombre, estatus, pin_hash, salt, aviso_version) values ('DEMO1','2001','Noche','activo', 'x', 'y', '2027-01') on conflict do nothing");
    const r = await adm('/pin', { empresa: 'DEMO1', num: '2001', pin: '222222' }); assert.equal(r.body.ok, true);
    await pool.query("insert into marcas (empresa_id, num, tipo, jornada_fecha, ts, lat, lng, idem) values ('DEMO1','2001','ENTRADA', '2020-01-01', now() - interval '8 hours', 0, 0, 'n1')");
    const s = await api({ accion: 'marcar', num: '2001', pin: '222222', tipo: 'SALIDA', idem: 'n2', ...gps });
    assert.equal(s.ok, true);
    const { rows: [m] } = await pool.query("select jornada_fecha from marcas where idem = 'n2'"); assert.equal(m.jornada_fecha, '2020-01-01');
  });
  await ok('jornada sin salida de hace más de 16 h permite nueva entrada y la marca', async () => {
    await pool.query("insert into empleados (empresa_id, num, nombre, estatus, aviso_version) values ('DEMO1','2002','Olvido','activo','2027-01') on conflict do nothing");
    await adm('/pin', { empresa: 'DEMO1', num: '2002', pin: '333333' });
    await pool.query("insert into marcas (empresa_id, num, tipo, jornada_fecha, ts, lat, lng, idem) values ('DEMO1','2002','ENTRADA', current_date - 1, now() - interval '20 hours', 0, 0, 'o1')");
    const e = await api({ accion: 'estado', num: '2002', pin: '333333' }); assert.equal(e.jornada_anterior_abierta, true); assert.deepEqual(e.permitidas, ['ENTRADA']);
    const r = await api({ accion: 'marcar', num: '2002', pin: '333333', tipo: 'ENTRADA', idem: 'o2', ...gps }); assert.equal(r.ok, true);
    const { rows: [m] } = await pool.query("select bandera from marcas where idem = 'o2'"); assert.match(m.bandera, /jornada_anterior_sin_salida/);
  });

  console.log('Distancia a la sede (opcional)');
  await ok('sin medir distancia no hay alerta ni distancia', async () => {
    const { rows: [m] } = await pool.query("select dist_sede_m, fuera_de_zona from marcas where idem = 'e1'"); assert.equal(m.dist_sede_m, null); assert.equal(m.fuera_de_zona, null);
  });
  await ok('midiendo distancia marca fuera de zona', async () => {
    await adm('/empresa', { id: 'DEMO2', razon_social: 'Otra', medir_distancia: true, sede_lat: 25.6866, sede_lng: -100.3161, min_entre_marcas_seg: 0, aviso_version: 'v1' });
    await adm('/empleados', { empresa: 'DEMO2', empleados: [{ num: '1', nombre: 'Lejos' }] });
    const pin = (await adm('/pin', { empresa: 'DEMO2', num: '1', pin: '444444' })).body.pin;
    await api({ accion: 'aceptar', empresa: 'DEMO2', num: '1', pin });
    const r = await api({ accion: 'marcar', empresa: 'DEMO2', num: '1', pin, tipo: 'ENTRADA', idem: 'd1', lat: 25.70, lng: -100.3161, precision: 10 });
    assert.equal(r.ok, true); assert.equal(r.fuera_de_zona, true);
  });
  await ok('dos empresas no se mezclan (mismo número de empleado)', async () => {
    const r = await api({ accion: 'estado', empresa: 'DEMO1', num: '1', pin: '444444' }); assert.equal(r.codigo, 'CREDENCIALES');
  });

  console.log('Dispositivos');
  await ok('la misma persona con su celular no genera banderas', async () => {
    const r = await marca('1002', 'SALIDA', 'dv1', { dispositivo_id: 'celA' }); assert.equal(r.ok, true);
    const { rows: [m] } = await pool.query("select bandera from marcas where idem = 'dv1'"); assert.equal(m.bandera, '');
  });
  await ok('otro empleado con el mismo celular queda señalado', async () => {
    const r = await marca('1003', 'SALIDA', 'dv2', { dispositivo_id: 'celA' }); assert.equal(r.ok, true);
    const { rows: [m] } = await pool.query("select bandera from marcas where idem = 'dv2'"); assert.match(m.bandera, /dispositivo_compartido/);
  });
  await ok('la misma persona con un celular nuevo queda señalada', async () => {
    const r = await marca('1002', 'ENTRADA', 'dv3', { dispositivo_id: 'celB' });
    assert.equal(r.ok, false); // reingreso en NO
    await adm('/empresa', { id: 'DEMO1', razon_social: 'Empresa Demo', permitir_reingreso: true });
    const r2 = await marca('1002', 'ENTRADA', 'dv4', { dispositivo_id: 'celB' }); assert.equal(r2.ok, true);
    const { rows: [m] } = await pool.query("select bandera from marcas where idem = 'dv4'"); assert.match(m.bandera, /dispositivo_nuevo/);
    await adm('/empresa', { id: 'DEMO1', razon_social: 'Empresa Demo', permitir_reingreso: false });
  });

  console.log('Marcas solo se agrega');
  await ok('no se puede modificar una marca', async () => { await assert.rejects(pool.query("update marcas set tipo = 'SALIDA' where idem = 'e1'"), /solo de agregar/); });
  await ok('no se puede borrar una marca', async () => { await assert.rejects(pool.query("delete from marcas where idem = 'e1'"), /solo de agregar/); });

  console.log('Cierre mensual, entrega y limpieza');
  const ins = (num, fecha, tipo, idem) => pool.query("insert into marcas (empresa_id, num, tipo, jornada_fecha, ts, lat, lng, idem) values ('DEMO1',$1,$2,$3::date,$3::timestamptz + interval '8 hours',0,0,$4)", [num, tipo, fecha, idem]);
  await ins('1001', '2025-01-10', 'ENTRADA', 'old1'); await ins('1001', '2025-01-10', 'SALIDA', 'old2');
  await ok('purgar sin cierre se rechaza', async () => { const r = await adm('/purgar', { empresa: 'DEMO1', periodo: '2025-01' }); assert.equal(r.status, 409); });
  let huella;
  await ok('el cierre trae el archivo y su huella', async () => { const r = await adm('/cierre', { empresa: 'DEMO1', periodo: '2025-01' }); assert.equal(r.body.filas, 2); huella = r.body.huella; assert.match(r.body.csv, /ENTRADA/); assert.equal(huella.length, 64); });
  await ok('sin acuse de entrega no se limpia', async () => { const r = await adm('/purgar', { empresa: 'DEMO1', periodo: '2025-01' }); assert.equal(r.status, 409); assert.match(r.body.mensaje, /acuse/); assert.equal(await cuenta("jornada_fecha = '2025-01-10'"), 2); });
  await ok('si los datos cambiaron después del cierre, no se limpia', async () => {
    await adm('/cierre/acuse', { empresa: 'DEMO1', periodo: '2025-01' });
    await ins('1002', '2025-01-11', 'ENTRADA', 'old3');
    const r = await adm('/purgar', { empresa: 'DEMO1', periodo: '2025-01' }); assert.equal(r.status, 409); assert.match(r.body.mensaje, /cambiaron/);
  });
  await ok('con cierre nuevo y acuse, se limpia solo ese mes', async () => {
    const c = await adm('/cierre', { empresa: 'DEMO1', periodo: '2025-01' }); assert.equal(c.body.filas, 3);
    await adm('/cierre/acuse', { empresa: 'DEMO1', periodo: '2025-01' });
    const antes = await cuenta();
    const r = await adm('/purgar', { empresa: 'DEMO1', periodo: '2025-01' }); assert.equal(r.body.ok, true); assert.equal(r.body.borradas, 3);
    assert.equal(await cuenta(), antes - 3);
    assert.equal((await adm('/purgar', { empresa: 'DEMO1', periodo: '2025-01' })).status, 409);
  });
  await ok('un mes reciente no se limpia aunque tenga acuse (plazo de retención)', async () => {
    const hoy = new Date().toISOString().slice(0, 7);
    await adm('/cierre', { empresa: 'DEMO1', periodo: hoy }); await adm('/cierre/acuse', { empresa: 'DEMO1', periodo: hoy });
    const r = await adm('/purgar', { empresa: 'DEMO1', periodo: hoy }); assert.equal(r.status, 409); assert.match(r.body.mensaje, /retención/);
  });

  srv.close(); await pool.end();
  console.log(fallos ? `\nHAY FALLOS: ${fallos} de ${n}` : `\nTodo en orden (${n} pruebas)`);
  process.exit(fallos ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
