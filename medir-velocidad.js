const { Pool } = require('pg'); const { createApp } = require('./app');
(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query("delete from bitacora; delete from dispositivos; select set_config('checador.purga','on',false)");
  const app = createApp({ pool, adminToken: 't', defaultEmpresa: 'V1' }); const srv = app.listen(0); const base = 'http://127.0.0.1:' + srv.address().port;
  const adm = (r, o) => fetch(base + '/admin' + r, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(o) }).then(x => x.json());
  await adm('/empresa', { id: 'V1', razon_social: 'Vel', min_entre_marcas_seg: 0, aviso_version: 'v' });
  const c = await adm('/empleados', { empresa: 'V1', empleados: Array.from({ length: 300 }, (_, i) => ({ num: String(2000 + i), nombre: 'P' + i })) });
  const api = o => fetch(base + '/api', { method: 'POST', body: JSON.stringify(o) }).then(x => x.json());
  const pin = c.pins_nuevos[0]; const cr = { num: pin.num, pin: pin.pin };
  await api({ accion: 'aceptar', ...cr });
  const t = async (f) => { const a = performance.now(); await f(); return Math.round(performance.now() - a); };
  const estado = []; for (let i = 0; i < 10; i++) estado.push(await t(() => api({ accion: 'estado', ...cr })));
  const m = []; const tipos = ['ENTRADA', 'SALIDA_COMIDA', 'REGRESO_COMIDA', 'SALIDA'];
  for (let i = 0; i < 4; i++) m.push(await t(() => api({ accion: 'marcar', ...cr, tipo: tipos[i], idem: 'v' + Date.now() + i, lat: 1, lng: 1, precision: 5 })));
  console.log('entrar (estado) ms:', estado.join(' '), '\nmarcar ms:', m.join(' '));
  // carga: 300 personas entrando a la vez
  const t0 = performance.now();
  await Promise.all(c.pins_nuevos.map(p => api({ accion: 'estado', num: p.num, pin: p.pin })));
  console.log('300 personas validando PIN a la vez: ' + Math.round(performance.now() - t0) + ' ms en total');
  srv.close(); await pool.end();
})();
