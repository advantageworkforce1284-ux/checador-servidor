// Panel y consola: usuarios con roles, sesiones, PIN a cargo de supervisores y consola de Advantage.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const plantilla = require('./plantilla');
const montarAnalisis = require('./analisis');

const IDLE_MIN = 30;      // se cierra la sesión tras 30 minutos sin usar
const ABS_HORAS = 12;     // y en todo caso a las 12 horas
const ALFABETO = 'abcdefghjkmnpqrstuvwxyz23456789'; // sin letras que se confunden (0/o, 1/l/i)

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function claveTemporal() {
  let s = '';
  for (let i = 0; i < 8; i++) s += ALFABETO[crypto.randomInt(ALFABETO.length)];
  return s.slice(0, 4) + '-' + s.slice(4);
}
// Si la persona escribe la clave temporal sin guion o en mayúsculas, también la aceptamos
function normalTemporal(s) {
  const l = String(s || '').toLowerCase().replace(/[\s-]/g, '');
  return l.length === 8 ? l.slice(0, 4) + '-' + l.slice(4) : null;
}
const correoNorm = s => String(s || '').trim().toLowerCase();

module.exports = function montar(app, ctx) {
  const { pool, express, scrypt, verificar, nuevaSal, pinAleatorio, log, cargarEmpresa, MENSAJES, horaTxt, paginaUrl } = ctx;

  /* ---------- Usuarios ---------- */
  async function crearOActualizarUsuario(q, u) {
    // Devuelve { clave } con la clave temporal solo si la persona es nueva
    const correo = correoNorm(u.correo);
    const { rows: [ex] } = await q.query('select id from usuarios_panel where empresa_id = $1 and correo = $2', [u.empresa, correo]);
    if (ex) {
      await q.query('update usuarios_panel set nombre = $3, rol = $4, num = $5, sedes = $6, puede_aprobar = $7, activo = true where id = $1 and empresa_id = $2',
        [ex.id, u.empresa, u.nombre || '', u.rol, u.num || null, u.sedes || null, !!u.puede_aprobar]);
      return { clave: null, nuevo: false };
    }
    const clave = claveTemporal(), salt = nuevaSal();
    await q.query('insert into usuarios_panel (empresa_id, correo, nombre, rol, num, sedes, puede_aprobar, pass_hash, salt, debe_cambiar) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)',
      [u.empresa, correo, u.nombre || '', u.rol, u.num || null, u.sedes || null, !!u.puede_aprobar, await scrypt(clave, salt), salt]);
    return { clave, nuevo: true };
  }
  async function restablecerClave(q, empresa, correo) {
    const clave = claveTemporal(), salt = nuevaSal();
    const r = await q.query('update usuarios_panel set pass_hash = $3, salt = $4, debe_cambiar = true, intentos = 0, bloqueado_hasta = null, activo = true where empresa_id = $1 and correo = $2 returning id',
      [empresa, correoNorm(correo), await scrypt(clave, salt), salt]);
    if (!r.rowCount) return null;
    await q.query('delete from sesiones where usuario_id = $1', [r.rows[0].id]);
    return clave;
  }

  /* ---------- Sesiones ---------- */
  const fallosIp = new Map(); // límite sencillo de intentos por dirección
  function ipDe(req) { return String(req.get('x-forwarded-for') || (req.socket && req.socket.remoteAddress) || '').split(',').pop().trim(); }
  function ipBloqueada(ip) { const f = (fallosIp.get(ip) || []).filter(t => Date.now() - t < 15 * 60000); fallosIp.set(ip, f); return f.length >= 20; }
  function ipFallo(ip) { const f = fallosIp.get(ip) || []; f.push(Date.now()); fallosIp.set(ip, f); }

  async function auth(req, res, next) {
    const t = String(req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!t) return res.status(401).json({ ok: false, codigo: 'SESION', mensaje: 'Inicia sesión para continuar.' });
    const { rows: [s] } = await pool.query(
      `select s.token_hash, extract(epoch from (now() - s.ultima)) as inactivo_s, extract(epoch from (now() - s.creada)) as edad_s, u.*
       from sesiones s join usuarios_panel u on u.id = s.usuario_id where s.token_hash = $1`, [sha(t)]);
    if (!s || !s.activo) return res.status(401).json({ ok: false, codigo: 'SESION', mensaje: 'Tu sesión terminó. Inicia sesión otra vez.' });
    if (s.inactivo_s > IDLE_MIN * 60 || s.edad_s > ABS_HORAS * 3600) {
      await pool.query('delete from sesiones where token_hash = $1', [s.token_hash]);
      return res.status(401).json({ ok: false, codigo: 'SESION', mensaje: 'Tu sesión se cerró por inactividad. Inicia sesión otra vez.' });
    }
    if (s.inactivo_s > 30) await pool.query('update sesiones set ultima = now() where token_hash = $1', [s.token_hash]);
    req.u = s;
    next();
  }
  const sinPendiente = (req, res, next) => req.u.debe_cambiar ? res.status(403).json({ ok: false, codigo: 'CAMBIAR_CLAVE', mensaje: 'Primero debes elegir tu contraseña nueva.' }) : next();
  const soloRol = (...roles) => (req, res, next) => roles.includes(req.u.rol) ? next() : res.status(403).json({ ok: false, codigo: 'PERMISO', mensaje: 'No tienes permiso para hacer esto.' });
  const actorDe = u => u.correo + ' (' + u.rol + ')';

  app.use((req, res, next) => {
    if (/^\/(consola|panel)(\/|$)/.test(req.path)) {
      res.set('X-Frame-Options', 'DENY');
      res.set('Referrer-Policy', 'no-referrer');
      res.set('X-Content-Type-Options', 'nosniff');
    }
    next();
  });

  /* ---------- Páginas ---------- */
  for (const [ruta, archivo, tipo] of [['/modulo.js', 'modulo.js', 'application/javascript; charset=utf-8'], ['/modulo.css', 'modulo.css', 'text/css; charset=utf-8']]) {
    app.get(ruta, (req, res) => { res.set('Cache-Control', 'no-cache'); res.type(tipo).sendFile(path.join(__dirname, archivo)); });
  }
  for (const [ruta, archivo] of [['/consola', 'consola.html'], ['/panel', 'panel.html']]) {
    app.get(ruta, (req, res) => {
      const f = path.join(__dirname, archivo);
      if (!fs.existsSync(f)) return res.status(404).send('Esta pantalla todavía no está disponible.');
      res.type('html').sendFile(f);
    });
  }

  /* ---------- Entrar, salir, cambiar contraseña ---------- */
  const panel = express.Router();
  panel.use(express.json({ limit: '100kb' }));

  panel.post('/login', async (req, res) => {
    const ip = ipDe(req);
    if (ipBloqueada(ip)) return res.status(429).json({ ok: false, mensaje: 'Demasiados intentos desde esta conexión. Espera unos minutos.' });
    const b = req.body || {};
    const empresa = String(b.empresa || '').trim().toUpperCase(), correo = correoNorm(b.correo), clave = String(b.clave || '');
    const MAL = { ok: false, mensaje: 'El correo o la contraseña no son correctos.' };
    const { rows: [u] } = await pool.query('select * from usuarios_panel where upper(empresa_id) = $1 and correo = $2', [empresa, correo]);
    if (!u || !u.activo) { await scrypt(clave, 'relleno'); ipFallo(ip); return res.status(401).json(MAL); }
    if (u.bloqueado_hasta && new Date(u.bloqueado_hasta) > new Date()) return res.status(423).json({ ok: false, mensaje: 'Tu acceso está bloqueado por varios intentos fallidos. Espera 15 minutos o pide a Advantage que lo restablezca.' });
    let bien = await verificar(clave, u.salt, u.pass_hash);
    if (!bien) { const alt = normalTemporal(clave); if (alt && alt !== clave) bien = await verificar(alt, u.salt, u.pass_hash); }
    if (!bien) {
      ipFallo(ip);
      const { rows: [r] } = await pool.query('update usuarios_panel set intentos = intentos + 1 where id = $1 returning intentos', [u.id]);
      if (r.intentos >= 5) { await pool.query("update usuarios_panel set bloqueado_hasta = now() + interval '15 minutes', intentos = 0 where id = $1", [u.id]); await log(pool, u.empresa_id, 'BLOQUEO_PANEL', u.correo, u.correo); }
      return res.status(401).json(MAL);
    }
    await pool.query('update usuarios_panel set intentos = 0, ultimo_acceso = now() where id = $1', [u.id]);
    const token = crypto.randomBytes(32).toString('hex');
    await pool.query('insert into sesiones (token_hash, usuario_id, ip) values ($1,$2,$3)', [sha(token), u.id, ip]);
    await pool.query("delete from sesiones where ultima < now() - interval '1 day'");
    const emp = u.rol === 'advantage' ? null : await cargarEmpresa(pool, u.empresa_id);
    await log(pool, u.empresa_id, 'ENTRADA_PANEL', u.correo, u.correo);
    res.json({ ok: true, token, usuario: { nombre: u.nombre, correo: u.correo, rol: u.rol, empresa: u.empresa_id, empresa_nombre: emp ? emp.razon_social : 'Advantage', debe_cambiar: u.debe_cambiar } });
  });

  panel.post('/salir', auth, async (req, res) => {
    await pool.query('delete from sesiones where token_hash = $1', [req.u.token_hash]);
    res.json({ ok: true });
  });

  panel.post('/cambiar-clave', auth, async (req, res) => {
    const { actual, nueva } = req.body || {};
    const u = req.u;
    let bien = await verificar(String(actual || ''), u.salt, u.pass_hash);
    if (!bien) { const alt = normalTemporal(actual); if (alt) bien = await verificar(alt, u.salt, u.pass_hash); }
    if (!bien) return res.status(401).json({ ok: false, mensaje: 'La contraseña actual no es correcta.' });
    const n = String(nueva || '');
    if (n.length < 8) return res.status(400).json({ ok: false, mensaje: 'La contraseña nueva debe tener al menos 8 caracteres.' });
    if (!/[A-Za-z]/.test(n) || !/\d/.test(n)) return res.status(400).json({ ok: false, mensaje: 'Usa letras y números en la contraseña nueva.' });
    if (n.toLowerCase() === u.correo || n === String(actual)) return res.status(400).json({ ok: false, mensaje: 'Elige una contraseña distinta a la anterior.' });
    const salt = nuevaSal();
    await pool.query('update usuarios_panel set pass_hash = $2, salt = $3, debe_cambiar = false where id = $1', [u.id, await scrypt(n, salt), salt]);
    await pool.query('delete from sesiones where usuario_id = $1 and token_hash <> $2', [u.id, u.token_hash]);
    await log(pool, u.empresa_id, 'CLAVE_CAMBIADA', u.correo, u.correo);
    res.json({ ok: true });
  });

  panel.get('/yo', auth, async (req, res) => {
    const u = req.u;
    const emp = u.rol === 'advantage' ? null : await cargarEmpresa(pool, u.empresa_id);
    res.json({ ok: true, usuario: { nombre: u.nombre, correo: u.correo, rol: u.rol, empresa: u.empresa_id, empresa_nombre: emp ? emp.razon_social : 'Advantage', es_prueba: !!(emp && emp.es_prueba), puede_aprobar: u.rol === 'admin' || u.puede_aprobar, num: u.num, debe_cambiar: u.debe_cambiar } });
  });

  /* ---------- Equipo, marcas, PIN y autorizaciones (administrador y supervisor de equipo) ---------- */
  const equipo = [auth, sinPendiente, soloRol('admin', 'supervisor')];
  // "Su equipo": el administrador ve a toda la empresa; el supervisor de equipo, a quienes lo tienen como supervisor
  const alcance = u => ({ todos: u.rol === 'admin', correo: u.correo });

  async function empleadoDelAlcance(u, num) {
    const a = alcance(u);
    const { rows: [e] } = await pool.query('select * from empleados where empresa_id = $1 and num = $2 and ($3::boolean or lower(supervisor) = $4)', [u.empresa_id, String(num || ''), a.todos, a.correo]);
    return e || null;
  }

  panel.get('/equipo', equipo, async (req, res) => {
    const u = req.u, emp = await cargarEmpresa(pool, u.empresa_id), a = alcance(u);
    const { rows } = await pool.query(
      `select e.num, e.nombre, e.apellidos, e.curp, e.puesto, e.sede, e.turno, e.estatus, e.supervisor, (e.pin_hash is not null) as tiene_pin, (e.bloqueado_hasta is not null and e.bloqueado_hasta > now()) as bloqueado,
              m.tipo as ultima_tipo, m.ts as ultima_ts, m.jornada_fecha as ultima_jornada, m.bandera as ultima_bandera,
              (select count(*)::int from marcas x where x.empresa_id = e.empresa_id and x.num = e.num and x.ts > now() - interval '7 days' and x.bandera like '%dispositivo_compartido%') as compartido_7d,
              exists (select 1 from autorizaciones z where z.empresa_id = e.empresa_id and z.num = e.num and z.usada is null and z.caduca > now()) as autorizado,
              extract(epoch from (now() - m.ts)) as hace_s
       from empleados e
       left join lateral (select tipo, ts, jornada_fecha, bandera from marcas where empresa_id = e.empresa_id and num = e.num order by ts desc limit 1) m on true
       where e.empresa_id = $1 and ($2::boolean or lower(e.supervisor) = $3)
       order by e.apellidos, e.nombre, e.num`, [u.empresa_id, a.todos, a.correo]);
    const maxS = emp.max_jornada_horas * 3600;
    const gente = rows.map(r => {
      let estado = 'Sin marcas';
      if (r.estatus !== 'activo') estado = 'Baja';
      else if (r.ultima_tipo) {
        if (r.ultima_tipo === 'SALIDA') estado = 'Ya salió';
        else if (r.hace_s > maxS) estado = 'Sin salida registrada';
        else estado = r.ultima_tipo === 'SALIDA_COMIDA' ? 'En comida' : 'Trabajando';
      }
      return {
        num: r.num, nombre: (r.nombre + ' ' + r.apellidos).trim(), nombre_pila: r.nombre, apellidos: r.apellidos, curp: r.curp, puesto: r.puesto, sede: r.sede, turno: r.turno, supervisor: r.supervisor,
        estatus: r.estatus, tiene_pin: r.tiene_pin, bloqueado: r.bloqueado, estado,
        ultima_marca: r.ultima_tipo ? { tipo: r.ultima_tipo, hora: horaTxt(r.ultima_ts, emp.zona_horaria), jornada: r.ultima_jornada } : null,
        alertas: { dispositivo_compartido: r.compartido_7d > 0, dispositivo_nuevo: /dispositivo_nuevo/.test(r.ultima_bandera || ''), jornada_anterior_sin_salida: /jornada_anterior_sin_salida/.test(r.ultima_bandera || '') },
        autorizado: r.autorizado
      };
    });
    res.json({ ok: true, rol: u.rol, empresa: emp.razon_social, total: gente.length, gente });
  });

  panel.get('/marcas', equipo, async (req, res) => {
    const u = req.u, emp = await cargarEmpresa(pool, u.empresa_id), a = alcance(u);
    const f = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null;
    const desde = f(req.query.desde), hasta = f(req.query.hasta) || desde;
    if (!desde) return res.status(400).json({ ok: false, mensaje: 'Indica la fecha.' });
    const { rows } = await pool.query(
      `select m.num, e.nombre, e.apellidos, m.tipo, m.ts, m.jornada_fecha, m.bandera, m.fuera_de_zona, m.dispositivo_id, m.ip
       from marcas m join empleados e on e.empresa_id = m.empresa_id and e.num = m.num
       where m.empresa_id = $1 and m.jornada_fecha between $2::date and $3::date and ($4::boolean or lower(e.supervisor) = $5) and ($6::text is null or m.num = $6)
       order by m.ts desc limit 3000`, [u.empresa_id, desde, hasta, a.todos, a.correo, req.query.num ? String(req.query.num) : null]);
    res.json({ ok: true, marcas: rows.map(r => ({ num: r.num, nombre: (r.nombre + ' ' + r.apellidos).trim(), tipo: r.tipo, hora: horaTxt(r.ts, emp.zona_horaria), fecha: r.jornada_fecha, banderas: r.bandera ? r.bandera.split(',') : [], fuera_de_zona: r.fuera_de_zona === true, dispositivo: u.rol === 'admin' ? r.dispositivo_id : undefined, ip: u.rol === 'admin' ? r.ip : undefined })) });
  });

  // El PIN lo genera el supervisor (o el administrador); aparece una sola vez
  panel.post('/pin', equipo, async (req, res) => {
    const u = req.u, num = String((req.body || {}).num || '');
    const e = await empleadoDelAlcance(u, num);
    if (!e) return res.status(404).json({ ok: false, mensaje: 'Esa persona no está en tu equipo.' });
    if (u.num && String(u.num) === num) return res.status(403).json({ ok: false, mensaje: 'No puedes restablecer tu propio PIN. Pídeselo a otro supervisor o al administrador.' });
    if (u.rol === 'supervisor') {
      const { rows: [adm] } = await pool.query("select 1 from usuarios_panel where empresa_id = $1 and num = $2 and rol = 'admin'", [u.empresa_id, num]);
      if (adm) return res.status(403).json({ ok: false, mensaje: 'El PIN de un administrador lo restablece otro administrador.' });
    }
    if (String(e.estatus).toLowerCase() !== 'activo') return res.status(409).json({ ok: false, mensaje: 'Esa persona está dada de baja.' });
    const pin = pinAleatorio(), salt = nuevaSal();
    await pool.query('update empleados set pin_hash = $3, salt = $4, intentos = 0, bloqueado_hasta = null where empresa_id = $1 and num = $2', [u.empresa_id, num, await scrypt(pin, salt), salt]);
    await log(pool, u.empresa_id, 'PIN_GENERADO', num, actorDe(u));
    res.json({ ok: true, num, nombre: (e.nombre + ' ' + e.apellidos).trim(), pin });
  });

  // Permiso de un solo uso para volver a entrar en el mismo ciclo de trabajo
  panel.post('/autorizar', equipo, async (req, res) => {
    const u = req.u, b = req.body || {}, num = String(b.num || ''), motivo = String(b.motivo || '').trim();
    if (u.rol === 'supervisor' && !u.puede_aprobar) return res.status(403).json({ ok: false, mensaje: 'No tienes permiso para autorizar. Pídeselo al administrador.' });
    if (motivo.length < 5) return res.status(400).json({ ok: false, mensaje: 'Escribe el motivo de la autorización.' });
    const e = await empleadoDelAlcance(u, num);
    if (!e) return res.status(404).json({ ok: false, mensaje: 'Esa persona no está en tu equipo.' });
    if (u.num && String(u.num) === num) return res.status(403).json({ ok: false, mensaje: 'No puedes autorizarte a ti mismo. Pídeselo a otra persona.' });
    const { rows: [v] } = await pool.query('select 1 from autorizaciones where empresa_id = $1 and num = $2 and usada is null and caduca > now()', [u.empresa_id, num]);
    if (v) return res.status(409).json({ ok: false, mensaje: 'Esa persona ya tiene una autorización vigente.' });
    await pool.query("insert into autorizaciones (empresa_id, num, motivo, dada_por, caduca) values ($1,$2,$3,$4, now() + interval '12 hours')", [u.empresa_id, num, motivo.slice(0, 300), u.correo]);
    await log(pool, u.empresa_id, 'AUTORIZACION_REINGRESO', num + ': ' + motivo, actorDe(u));
    res.json({ ok: true, mensaje: 'Listo. ' + (e.nombre + ' ' + e.apellidos).trim() + ' puede volver a entrar una vez en las próximas 12 horas.' });
  });

  /* ---------- Descargas en CSV (abre en Excel) ---------- */
  const csvCelda = t => /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  // Evita que Excel interprete texto como fórmula: se antepone un apóstrofo a lo que empieza con = + - @
  const seguro = v => { const t = v === null || v === undefined ? '' : String(v); return /^[=+\-@]/.test(t) ? "'" + t : t; };
  const csv = (cols, filas) => '\ufeff' + [cols.join(','), ...filas.map(f => f.map(v => csvCelda(seguro(v))).join(','))].join('\r\n') + '\r\n';
  const enviarCsv = (res, nombre, texto) => { res.set('Content-Type', 'text/csv; charset=utf-8'); res.set('Content-Disposition', 'attachment; filename="' + nombre + '"'); res.send(texto); };

  panel.get('/marcas.csv', equipo, async (req, res) => {
    const u = req.u, emp = await cargarEmpresa(pool, u.empresa_id), a = alcance(u);
    const f = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null;
    const desde = f(req.query.desde), hasta = f(req.query.hasta) || desde;
    if (!desde) return res.status(400).json({ ok: false, mensaje: 'Indica desde qué fecha.' });
    const { rows } = await pool.query(
      `select m.num, e.nombre, e.apellidos, m.jornada_fecha::text as fecha, to_char(m.ts at time zone $7, 'HH24:MI:SS') as hora, m.tipo, m.fuera_de_zona, m.dist_sede_m, m.bandera, m.dispositivo_id, m.ip
       from marcas m join empleados e on e.empresa_id = m.empresa_id and e.num = m.num
       where m.empresa_id = $1 and m.jornada_fecha between $2::date and $3::date and ($4::boolean or lower(e.supervisor) = $5) and ($6::text is null or m.num = $6)
       order by m.jornada_fecha, e.apellidos, e.nombre, m.ts limit 100000`, [u.empresa_id, desde, hasta, a.todos, a.correo, req.query.num ? String(req.query.num) : null, emp.zona_horaria]);
    const NOMBRES = { ENTRADA: 'Entrada', SALIDA_COMIDA: 'Salida a comer', REGRESO_COMIDA: 'Regreso de comer', SALIDA: 'Salida' };
    const cols = ['Número', 'Nombre', 'Fecha de la jornada', 'Hora', 'Tipo de marca', 'Fuera de zona', 'Distancia a la sede (m)', 'Observaciones'].concat(u.rol === 'admin' ? ['Dispositivo', 'IP'] : []);
    const filas = rows.map(r => [r.num, (r.nombre + ' ' + r.apellidos).trim(), r.fecha, r.hora, NOMBRES[r.tipo] || r.tipo, r.fuera_de_zona === true ? 'Sí' : r.fuera_de_zona === false ? 'No' : '', r.dist_sede_m === null ? '' : r.dist_sede_m, r.bandera || ''].concat(u.rol === 'admin' ? [r.dispositivo_id || '', r.ip || ''] : []));
    await log(pool, u.empresa_id, 'DESCARGA_MARCAS', desde + ' a ' + hasta + ' (' + filas.length + ' filas)', actorDe(u));
    enviarCsv(res, 'marcas_' + u.empresa_id + '_' + desde + '_a_' + hasta + '.csv', csv(cols, filas));
  });

  panel.get('/empleados.csv', equipo, async (req, res) => {
    const u = req.u, a = alcance(u);
    const { rows } = await pool.query('select num, nombre, apellidos, curp, puesto, sede, turno, supervisor, estatus, fecha_ingreso::text as ingreso from empleados where empresa_id = $1 and ($2::boolean or lower(supervisor) = $3) order by apellidos, nombre, num', [u.empresa_id, a.todos, a.correo]);
    await log(pool, u.empresa_id, 'DESCARGA_PERSONAL', rows.length + ' personas', actorDe(u));
    enviarCsv(res, 'personal_' + u.empresa_id + '.csv', csv(['Número', 'Nombre', 'Apellidos', 'CURP', 'Puesto', 'Sede', 'Turno', 'Supervisor', 'Estatus', 'Fecha de ingreso'], rows.map(r => [r.num, r.nombre, r.apellidos, r.curp, r.puesto, r.sede, r.turno, r.supervisor, r.estatus, r.ingreso])));
  });

  /* ---------- Altas, bajas y correcciones (el número de empleado no se cambia) ---------- */
  panel.get('/catalogos', equipo, async (req, res) => {
    const u = req.u;
    const { rows: sedes } = await pool.query('select nombre from sedes where empresa_id = $1 order by nombre', [u.empresa_id]);
    const { rows: turnos } = await pool.query('select nombre from turnos where empresa_id = $1 order by nombre', [u.empresa_id]);
    const { rows: sup } = await pool.query("select correo, nombre from usuarios_panel where empresa_id = $1 and activo and rol in ('admin','supervisor') order by nombre", [u.empresa_id]);
    res.json({ ok: true, sedes: sedes.map(x => x.nombre), turnos: turnos.map(x => x.nombre), supervisores: u.rol === 'admin' ? sup : [{ correo: u.correo, nombre: u.nombre }] });
  });

  const limpio = (v, max = 120) => String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
  const CAMPOS = ['nombre', 'apellidos', 'curp', 'puesto', 'sede', 'turno'];
  function validarCampos(c, exigirNombre) {
    if (exigirNombre && (!c.nombre || !c.apellidos)) return 'Escribe el nombre y los apellidos.';
    if (c.curp && !plantilla.curpValida(c.curp)) return 'La CURP no tiene un formato válido (18 caracteres).';
    return null;
  }

  panel.post('/empleado/alta', equipo, async (req, res) => {
    const u = req.u, b = req.body || {};
    const num = limpio(b.num, 30);
    if (!/^[A-Za-z0-9._-]{1,30}$/.test(num)) return res.status(400).json({ ok: false, mensaje: 'El número de empleado solo puede llevar letras, números, punto, guion o guion bajo.' });
    const c = { nombre: limpio(b.nombre), apellidos: limpio(b.apellidos), curp: limpio(b.curp, 18).toUpperCase(), puesto: limpio(b.puesto), sede: limpio(b.sede), turno: limpio(b.turno) };
    const err = validarCampos(c, true); if (err) return res.status(400).json({ ok: false, mensaje: err });
    let sup = u.correo;
    if (u.rol === 'admin' && b.supervisor) { const { rows: [x] } = await pool.query("select correo from usuarios_panel where empresa_id = $1 and correo = $2 and activo and rol in ('admin','supervisor')", [u.empresa_id, correoNorm(b.supervisor)]); if (!x) return res.status(400).json({ ok: false, mensaje: 'Ese supervisor no existe en la empresa.' }); sup = x.correo; }
    const { rows: [ya] } = await pool.query('select estatus from empleados where empresa_id = $1 and num = $2', [u.empresa_id, num]);
    if (ya) return res.status(409).json({ ok: false, mensaje: 'Ya existe una persona con el número ' + num + (String(ya.estatus).toLowerCase() === 'baja' ? ' (está dada de baja; si es la misma persona, reactívala).' : '. Usa otro número.') });
    try {
      await pool.query("insert into empleados (empresa_id, num, nombre, apellidos, curp, puesto, sede, turno, supervisor, estatus, fecha_ingreso) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'activo', (now() at time zone (select zona_horaria from empresas where id = $1))::date)",
        [u.empresa_id, num, c.nombre, c.apellidos, c.curp || null, c.puesto || null, c.sede || null, c.turno || null, sup]);
    } catch (e) { if (e && e.code === '23505') return res.status(409).json({ ok: false, mensaje: 'Esa CURP ya está registrada en la empresa con otro número.' }); throw e; }
    await log(pool, u.empresa_id, 'EMPLEADO_ALTA', num + ' ' + c.nombre + ' ' + c.apellidos, actorDe(u));
    res.json({ ok: true, num, mensaje: 'Listo. ' + c.nombre + ' quedó dado de alta. Falta generarle su PIN.' });
  });

  panel.post('/empleado/corregir', equipo, async (req, res) => {
    const u = req.u, b = req.body || {}, num = String(b.num || '');
    const e = await empleadoDelAlcance(u, num);
    if (!e) return res.status(404).json({ ok: false, mensaje: 'Esa persona no está en tu equipo.' });
    const c = {};
    for (const k of CAMPOS) if (b[k] !== undefined) c[k] = k === 'curp' ? limpio(b[k], 18).toUpperCase() : limpio(b[k]);
    const err = validarCampos({ ...e, ...c }, false); if (err) return res.status(400).json({ ok: false, mensaje: err });
    if ((c.nombre !== undefined && !c.nombre) || (c.apellidos !== undefined && !c.apellidos)) return res.status(400).json({ ok: false, mensaje: 'El nombre y los apellidos no pueden quedar vacíos.' });
    let supNuevo;
    if (u.rol === 'admin' && b.supervisor !== undefined) {
      const { rows: [x] } = await pool.query("select correo from usuarios_panel where empresa_id = $1 and correo = $2 and activo and rol in ('admin','supervisor')", [u.empresa_id, correoNorm(b.supervisor)]);
      if (!x) return res.status(400).json({ ok: false, mensaje: 'Ese supervisor no existe en la empresa.' }); supNuevo = x.correo;
    }
    const cambios = [];
    for (const k of CAMPOS) if (c[k] !== undefined && String(c[k] || '') !== String(e[k] || '')) cambios.push([k, e[k] || '', c[k]]);
    if (supNuevo !== undefined && String(supNuevo) !== String(e.supervisor || '').toLowerCase()) cambios.push(['supervisor', e.supervisor || '', supNuevo]);
    if (!cambios.length) return res.json({ ok: true, mensaje: 'No había nada que cambiar.' });
    const sets = cambios.map((x, i) => x[0] + ' = $' + (i + 3)).join(', ');
    try { await pool.query('update empleados set ' + sets + ' where empresa_id = $1 and num = $2', [u.empresa_id, num, ...cambios.map(x => x[2] || null)]); }
    catch (er) { if (er && er.code === '23505') return res.status(409).json({ ok: false, mensaje: 'Esa CURP ya está registrada en la empresa con otro número.' }); throw er; }
    await log(pool, u.empresa_id, 'EMPLEADO_CORREGIDO', num + ': ' + cambios.map(x => x[0] + ' "' + x[1] + '" → "' + x[2] + '"').join('; '), actorDe(u));
    res.json({ ok: true, mensaje: 'Cambios guardados.' });
  });

  panel.post('/empleado/estatus', equipo, async (req, res) => {
    const u = req.u, b = req.body || {}, num = String(b.num || ''), nuevo = b.estatus === 'baja' ? 'baja' : b.estatus === 'activo' ? 'activo' : null;
    if (!nuevo) return res.status(400).json({ ok: false, mensaje: 'Indica si es alta o baja.' });
    const e = await empleadoDelAlcance(u, num);
    if (!e) return res.status(404).json({ ok: false, mensaje: 'Esa persona no está en tu equipo.' });
    if (u.num && String(u.num) === num) return res.status(403).json({ ok: false, mensaje: 'No puedes darte de baja a ti mismo.' });
    if (nuevo === 'baja') {
      const { rows: [adm] } = await pool.query("select 1 from usuarios_panel where empresa_id = $1 and num = $2 and rol = 'admin' and activo", [u.empresa_id, num]);
      if (adm && u.rol !== 'admin') return res.status(403).json({ ok: false, mensaje: 'La baja de un administrador la hace otro administrador.' });
    }
    await pool.query('update empleados set estatus = $3 where empresa_id = $1 and num = $2', [u.empresa_id, num, nuevo]);
    await log(pool, u.empresa_id, nuevo === 'baja' ? 'EMPLEADO_BAJA' : 'EMPLEADO_REACTIVADO', num + (b.motivo ? ': ' + limpio(b.motivo, 200) : ''), actorDe(u));
    res.json({ ok: true, mensaje: nuevo === 'baja' ? 'Dado de baja. Su historial se conserva y ya no puede marcar.' : 'Reactivado.' });
  });

  // PIN para todos los del equipo que todavía no tienen; se muestran una sola vez
  panel.post('/pines-faltantes', equipo, async (req, res) => {
    const u = req.u, a = alcance(u);
    const { rows } = await pool.query("select e.num, e.nombre, e.apellidos from empleados e where e.empresa_id = $1 and lower(e.estatus) = 'activo' and e.pin_hash is null and ($2::boolean or lower(e.supervisor) = $3) and ($4::text is null or e.num <> $4) order by e.apellidos, e.nombre", [u.empresa_id, a.todos, a.correo, u.num ? String(u.num) : null]);
    const pines = [];
    for (const r of rows) {
      const pin = pinAleatorio(), salt = nuevaSal();
      await pool.query('update empleados set pin_hash = $3, salt = $4, intentos = 0, bloqueado_hasta = null where empresa_id = $1 and num = $2', [u.empresa_id, r.num, await scrypt(pin, salt), salt]);
      pines.push({ num: r.num, nombre: (r.nombre + ' ' + r.apellidos).trim(), pin });
    }
    await log(pool, u.empresa_id, 'PIN_GENERADO_LOTE', pines.length + ' personas', actorDe(u));
    res.json({ ok: true, pines });
  });

  /* ---------- Análisis de jornadas (mismo cálculo para panel y consola) ---------- */
  const A = montarAnalisis({ pool, cargarEmpresa, log, csv, enviarCsv });
  const scopeP = req => ({ empresa_id: req.u.empresa_id, todos: req.u.rol === 'admin', correo: req.u.correo, actor: actorDe(req.u), puedeEditarReglas: req.u.rol === 'admin' });
  const conScope = (h, sf) => (req, res, next) => Promise.resolve(h(req, res, sf(req))).catch(next);
  panel.get('/jornadas', equipo, conScope(A.jornadas, scopeP));
  panel.get('/semana', equipo, conScope(A.semana, scopeP));
  panel.get('/asistencia.csv', equipo, conScope(A.csvAsistencia, scopeP));
  panel.get('/ajustes', equipo, conScope(A.ajustesLista, scopeP));
  panel.get('/marcas-dia', equipo, conScope(A.marcasDia, scopeP));
  panel.post('/ajuste', equipo, conScope(A.ajusteNuevo, scopeP));
  panel.post('/ajuste/resolver', equipo, conScope(A.ajusteResolver, scopeP));
  panel.get('/reglas', equipo, conScope(A.reglasGet, scopeP));
  panel.post('/reglas', equipo, conScope(A.reglasSet, scopeP));
  panel.get('/bitacora', equipo, conScope(A.bitacora, scopeP));

  app.use('/panel', panel);

  /* ---------- Consola de Advantage ---------- */
  const consola = express.Router();
  consola.use(express.json({ limit: '8mb' }));
  consola.use(auth, sinPendiente, soloRol('advantage'));

  const enlace = cod => paginaUrl + '?e=' + encodeURIComponent(cod);
  const codigoOk = c => /^[A-Z0-9]{3,12}$/.test(c);

  consola.get('/plantilla', (req, res) => {
    const f = path.join(__dirname, 'plantilla-alta-empresa.xlsx');
    if (!fs.existsSync(f)) return res.status(404).json({ ok: false, mensaje: 'La plantilla no está disponible.' });
    res.download(f, 'plantilla-alta-empresa.xlsx');
  });

  // Uso del servidor: qué tan lleno está (para avisar antes de que se acabe la capacidad)
  consola.get('/estado', async (req, res) => {
    const limGb = Number(process.env.DB_LIMITE_GB) || 5, limMem = Number(process.env.MEM_LIMITE_MB) || 512;
    const { rows: [d] } = await pool.query('select pg_database_size(current_database())::float8 as bytes');
    const { rows: [m] } = await pool.query("select count(*)::int as total, count(*) filter (where ts > now() - interval '7 days')::int as sem from marcas");
    const { rows: [c] } = await pool.query("select count(*)::int as n from pg_stat_activity where datname = current_database()");
    const { rows: [mx] } = await pool.query("select setting::int as n from pg_settings where name = 'max_connections'");
    const mem = process.memoryUsage().rss / 1048576;
    const usoDb = d.bytes / (limGb * 1073741824) * 100, usoMem = mem / limMem * 100, usoCon = c.n / mx.n * 100;
    // Días que faltan para llenar el disco si sigue creciendo al ritmo de la última semana
    let dias = null;
    if (m.sem > 0 && m.total > 0) { const bytesPorMarca = d.bytes / m.total; const libres = limGb * 1073741824 - d.bytes; dias = Math.max(0, Math.round(libres / (bytesPorMarca * m.sem / 7))); }
    const nivel = p => p >= 85 ? 'rojo' : p >= 70 ? 'amarillo' : 'verde';
    const medidas = [
      { id: 'disco', nombre: 'Base de datos (almacenamiento)', uso: +usoDb.toFixed(1), detalle: (d.bytes / 1048576).toFixed(0) + ' MB de ' + (limGb * 1024) + ' MB', nivel: nivel(usoDb) },
      { id: 'memoria', nombre: 'Memoria del servidor', uso: +usoMem.toFixed(1), detalle: mem.toFixed(0) + ' MB de ' + limMem + ' MB', nivel: nivel(usoMem) },
      { id: 'conexiones', nombre: 'Conexiones a la base', uso: +usoCon.toFixed(1), detalle: c.n + ' de ' + mx.n, nivel: nivel(usoCon) }
    ];
    const peor = medidas.some(x => x.nivel === 'rojo') ? 'rojo' : medidas.some(x => x.nivel === 'amarillo') ? 'amarillo' : 'verde';
    res.json({ ok: true, general: peor, medidas, marcas_total: m.total, marcas_semana: m.sem, dias_para_llenar_disco: dias });
  });

  consola.get('/empresas', async (req, res) => {
    const { rows } = await pool.query(
      `select e.id, e.razon_social, e.es_prueba, e.creada,
              (select count(*)::int from empleados x where x.empresa_id = e.id and lower(x.estatus) = 'activo') as empleados,
              (select count(*)::int from usuarios_panel p where p.empresa_id = e.id and p.rol = 'admin' and p.activo) as administradores,
              (select count(*)::int from usuarios_panel p where p.empresa_id = e.id and p.rol = 'supervisor' and p.activo) as supervisores,
              (select count(*)::int from empleados x where x.empresa_id = e.id and lower(x.estatus) = 'activo' and x.pin_hash is null) as sin_pin
       from empresas e order by e.creada desc`);
    res.json({ ok: true, empresas: rows.map(r => ({ ...r, enlace: enlace(r.id) })) });
  });

  consola.get('/empresa', async (req, res) => {
    const id = String(req.query.id || '').toUpperCase(), emp = await cargarEmpresa(pool, id);
    if (!emp) return res.status(404).json({ ok: false, mensaje: MENSAJES.EMPRESA });
    const { rows: usuarios } = await pool.query('select correo, nombre, rol, puede_aprobar, activo, debe_cambiar, ultimo_acceso from usuarios_panel where empresa_id = $1 order by rol, nombre', [id]);
    const { rows: [c] } = await pool.query("select count(*)::int as total, count(*) filter (where lower(estatus) = 'activo')::int as activos, count(*) filter (where lower(estatus) = 'activo' and pin_hash is null)::int as sin_pin from empleados where empresa_id = $1", [id]);
    const qr = await QRCode.toString(enlace(id), { type: 'svg', margin: 1, width: 220 });
    res.json({ ok: true, empresa: { id, razon_social: emp.razon_social, es_prueba: emp.es_prueba, zona_horaria: emp.zona_horaria }, enlace: enlace(id), qr, empleados: c, usuarios });
  });

  // Revisa el Excel sin guardar nada y explica qué pasaría
  async function analizar(archivo, codigo) {
    let buf;
    try { buf = Buffer.from(String(archivo || ''), 'base64'); } catch (e) { buf = Buffer.alloc(0); }
    if (!buf.length) return { plan: { ilegible: true, errores: [{ hoja: 'Archivo', fila: null, mensaje: 'No recibí el archivo.' }], avisos: [] } };
    const plan = await plantilla.leer(buf);
    if (plan.ilegible) return { plan };
    const { rows: ids } = await pool.query('select id from empresas');
    const existentes = new Set(ids.map(r => r.id));
    codigo = String(codigo || '').trim().toUpperCase() || plantilla.sugerirCodigo(plan.empresa.nombre_comercial || plan.empresa.razon_social, existentes);
    if (!codigoOk(codigo)) plan.errores.push({ hoja: 'Empresa', fila: null, mensaje: 'El código de la empresa debe tener de 3 a 12 letras o números, sin espacios ni símbolos.' });
    if (codigo === 'ADVANTAGE') plan.errores.push({ hoja: 'Empresa', fila: null, mensaje: 'Ese código está reservado. Elige otro.' });
    const existe = existentes.has(codigo);

    // Comparación con lo que ya hay en la base
    const nums = plan.empleados.filter(e => e.ok).map(e => e.num), curps = plan.empleados.filter(e => e.ok).map(e => e.curp);
    const { rows: ya } = existe && nums.length ? await pool.query('select * from empleados where empresa_id = $1 and num = any($2)', [codigo, nums]) : { rows: [] };
    const yaPorNum = new Map(ya.map(r => [r.num, r]));
    const { rows: choques } = existe && curps.length ? await pool.query('select num, curp from empleados where empresa_id = $1 and curp = any($2)', [codigo, curps]) : { rows: [] };
    for (const ch of choques) {
      const fila = plan.empleados.find(e => e.ok && e.curp === ch.curp && e.num !== ch.num);
      if (fila) { fila.ok = false; plan.errores.push({ hoja: 'Empleados', fila: fila.fila, mensaje: 'Empleado ' + fila.num + ': esa CURP ya está registrada con el número ' + ch.num + '. El número de empleado no se puede cambiar; si es la misma persona, usa su número original.' }); }
    }
    const CAMPOS = [['nombre', 'nombre'], ['apellidos', 'apellidos'], ['curp', 'CURP'], ['puesto', 'puesto'], ['sede', 'sede'], ['turno', 'turno'], ['tipo_jornada', 'tipo de jornada'], ['comida', 'comida'], ['descanso', 'descanso'], ['supervisor', 'supervisor'], ['estatus', 'estatus']];
    const nuevos = [], cambios = [];
    let sinCambios = 0;
    for (const e of plan.empleados.filter(x => x.ok)) {
      const r = yaPorNum.get(e.num);
      if (!r) { nuevos.push(e.num); continue; }
      const dif = CAMPOS.filter(([k]) => String(r[k] || '').trim().toLowerCase() !== String(e[k] || '').trim().toLowerCase()).map(([k, etq]) => ({ campo: etq, antes: r[k] || '', despues: e[k] || '' }));
      if (dif.length) cambios.push({ num: e.num, nombre: (e.nombre + ' ' + e.apellidos).trim(), cambios: dif }); else sinCambios++;
    }
    const { rows: us } = existe ? await pool.query('select correo from usuarios_panel where empresa_id = $1', [codigo]) : { rows: [] };
    const correosYa = new Set(us.map(r => r.correo));
    const supOk = plan.supervisores.filter(s => s.ok);
    return { plan, codigo, existe, nuevos, cambios, sinCambios, usuarios_nuevos: supOk.filter(s => !correosYa.has(s.correo)).length, usuarios_existentes: supOk.filter(s => correosYa.has(s.correo)).length };
  }

  function resumenRevision(a) {
    const p = a.plan;
    if (p.ilegible) return { ok: false, bloqueado: true, errores: p.errores, avisos: p.avisos || [] };
    const globales = p.errores.filter(e => !e.fila), filas = p.errores.filter(e => e.fila);
    return {
      ok: true, bloqueado: globales.length > 0,
      codigo: a.codigo, existe: a.existe,
      empresa: { nombre: p.empresa.nombre_comercial || p.empresa.razon_social, razon_social: p.empresa.razon_social, zona_horaria: p.empresa.zona_horaria, mide_distancia: p.empresa.medir_distancia },
      conteos: {
        sedes: p.sedes.length, turnos: p.turnos.length,
        administradores: p.supervisores.filter(s => s.ok && s.nivel === 'admin').length, supervisores: p.supervisores.filter(s => s.ok && s.nivel === 'supervisor').length,
        empleados_listos: p.empleados.filter(e => e.ok).length, empleados_con_problemas: p.empleados.filter(e => !e.ok).length,
        nuevos: a.nuevos.length, con_cambios: a.cambios.length, sin_cambios: a.sinCambios, usuarios_nuevos: a.usuarios_nuevos, usuarios_existentes: a.usuarios_existentes
      },
      errores_globales: globales, errores_filas: filas, avisos: p.avisos, cambios: a.cambios.slice(0, 40), enlace: enlace(a.codigo)
    };
  }

  consola.post('/revisar', async (req, res) => {
    const a = await analizar((req.body || {}).archivo, (req.body || {}).codigo);
    res.json(resumenRevision(a));
  });

  consola.post('/aplicar', async (req, res) => {
    const b = req.body || {}, u = req.u;
    const a = await analizar(b.archivo, b.codigo);
    const p = a.plan;
    if (p.ilegible || p.errores.some(e => !e.fila)) return res.status(409).json({ ok: false, mensaje: 'El archivo todavía tiene problemas que impiden crear la empresa. Revísalos y vuelve a subirlo.' });
    const conProblemas = p.errores.filter(e => e.fila).length;
    if (conProblemas && !b.omitir) return res.status(409).json({ ok: false, mensaje: 'Hay filas con problemas. Corrígelas o confirma que se omitan.' });

    const codigo = a.codigo, c = await pool.connect();
    try {
      await c.query('begin');
      await c.query('select pg_advisory_xact_lock(hashtext($1))', ['plantilla:' + codigo]);
      const nombre = p.empresa.nombre_comercial || p.empresa.razon_social;
      const aviso = p.empresa.aviso_texto || null;
      const ahora = new Date(), version = ahora.getUTCFullYear() + '-' + String(ahora.getUTCMonth() + 1).padStart(2, '0');
      if (a.existe) {
        await c.query('update empresas set razon_social = $2, zona_horaria = $3, medir_distancia = $4, ficha = $5' + (aviso ? ', aviso_texto = $6' : '') + ' where id = $1',
          aviso ? [codigo, nombre, p.empresa.zona_horaria, p.empresa.medir_distancia, p.empresa.ficha, aviso] : [codigo, nombre, p.empresa.zona_horaria, p.empresa.medir_distancia, p.empresa.ficha]);
      } else {
        await c.query('insert into empresas (id, razon_social, zona_horaria, medir_distancia, ficha, es_prueba, aviso_version' + (aviso ? ', aviso_texto' : '') + ') values ($1,$2,$3,$4,$5,$6,$7' + (aviso ? ',$8' : '') + ')',
          aviso ? [codigo, nombre, p.empresa.zona_horaria, p.empresa.medir_distancia, p.empresa.ficha, !!b.es_prueba, version, aviso] : [codigo, nombre, p.empresa.zona_horaria, p.empresa.medir_distancia, p.empresa.ficha, !!b.es_prueba, version]);
      }
      for (const s of p.sedes) await c.query('insert into sedes (empresa_id, nombre, direccion, lat, lng, radio_m, notas) values ($1,$2,$3,$4,$5,$6,$7) on conflict (empresa_id, nombre) do update set direccion = excluded.direccion, lat = excluded.lat, lng = excluded.lng, radio_m = excluded.radio_m, notas = excluded.notas', [codigo, s.nombre, s.direccion, s.lat, s.lng, s.radio_m, s.notas]);
      for (const t of p.turnos) await c.query('insert into turnos (empresa_id, nombre, tipo_jornada, entrada, salida, comida_min, comida_modo, descanso, notas) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (empresa_id, nombre) do update set tipo_jornada = excluded.tipo_jornada, entrada = excluded.entrada, salida = excluded.salida, comida_min = excluded.comida_min, comida_modo = excluded.comida_modo, descanso = excluded.descanso, notas = excluded.notas', [codigo, t.nombre, t.tipo_jornada, t.entrada, t.salida, t.comida_min, t.comida_modo, t.descanso, t.notas]);

      const cambiosPorNum = new Map(a.cambios.map(x => [x.num, x]));
      for (const e of p.empleados.filter(x => x.ok)) {
        await c.query(
          `insert into empleados (empresa_id, num, nombre, apellidos, curp, puesto, sede, turno, tipo_jornada, comida, descanso, fecha_ingreso, supervisor, contacto, estatus)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
           on conflict (empresa_id, num) do update set nombre=excluded.nombre, apellidos=excluded.apellidos, curp=excluded.curp, puesto=excluded.puesto, sede=excluded.sede, turno=excluded.turno,
             tipo_jornada=excluded.tipo_jornada, comida=excluded.comida, descanso=excluded.descanso, fecha_ingreso=excluded.fecha_ingreso, supervisor=excluded.supervisor, contacto=excluded.contacto, estatus=excluded.estatus`,
          [codigo, e.num, e.nombre, e.apellidos, e.curp, e.puesto, e.sede, e.turno, e.tipo_jornada, e.comida, e.descanso, e.fecha_ingreso, e.supervisor || null, e.contacto || null, e.estatus]);
        const cam = cambiosPorNum.get(e.num);
        if (cam) await log(c, codigo, 'EMPLEADO_CORREGIDO', e.num + ': ' + cam.cambios.map(x => x.campo + ' "' + x.antes + '" → "' + x.despues + '"').join('; '), actorDe(u));
      }

      const accesos = [];
      for (const s of p.supervisores.filter(x => x.ok)) {
        const r = await crearOActualizarUsuario(c, { empresa: codigo, correo: s.correo, nombre: s.nombre, rol: s.nivel, num: s.num, sedes: s.sedes, puede_aprobar: s.puede_aprobar });
        accesos.push({ nombre: s.nombre, correo: s.correo, rol: s.nivel, clave: r.clave });
      }
      const { rows: [ad] } = await c.query("select count(*)::int as n from usuarios_panel where empresa_id = $1 and rol = 'admin' and activo", [codigo]);
      if (!ad.n) { await c.query('rollback'); return res.status(409).json({ ok: false, mensaje: 'La empresa se quedaría sin administrador.' }); }
      await log(c, codigo, a.existe ? 'EMPRESA_ACTUALIZADA' : 'EMPRESA_CREADA', a.nuevos.length + ' empleados nuevos, ' + a.cambios.length + ' corregidos, ' + conProblemas + ' filas omitidas', actorDe(u));
      await c.query('commit');
      const qr = await QRCode.toString(enlace(codigo), { type: 'svg', margin: 1, width: 220 });
      res.json({
        ok: true, codigo, empresa: nombre, existia: a.existe, enlace: enlace(codigo), qr, accesos, avisos: p.avisos,
        resumen: { empleados_nuevos: a.nuevos.length, empleados_corregidos: a.cambios.length, sin_cambios: a.sinCambios, filas_omitidas: conProblemas, sedes: p.sedes.length, turnos: p.turnos.length }
      });
    } catch (err) { try { await c.query('rollback'); } catch (x) {} throw err; } finally { c.release(); }
  });

  consola.post('/acceso/restablecer', async (req, res) => {
    const { empresa, correo } = req.body || {};
    const clave = await restablecerClave(pool, String(empresa || '').toUpperCase(), correo);
    if (!clave) return res.status(404).json({ ok: false, mensaje: 'No encontré a esa persona en esa empresa.' });
    await log(pool, String(empresa).toUpperCase(), 'ACCESO_RESTABLECIDO', correo, actorDe(req.u));
    res.json({ ok: true, clave });
  });

  consola.post('/acceso/crear', async (req, res) => {
    const b = req.body || {}, empresa = String(b.empresa || '').toUpperCase();
    if (!(await cargarEmpresa(pool, empresa))) return res.status(404).json({ ok: false, mensaje: MENSAJES.EMPRESA });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correoNorm(b.correo))) return res.status(400).json({ ok: false, mensaje: 'Escribe un correo válido.' });
    if (!String(b.nombre || '').trim()) return res.status(400).json({ ok: false, mensaje: 'Escribe el nombre.' });
    const rol = b.nivel === 'admin' ? 'admin' : 'supervisor';
    const r = await crearOActualizarUsuario(pool, { empresa, correo: b.correo, nombre: String(b.nombre).trim(), rol, puede_aprobar: rol === 'admin' || b.puede_aprobar !== false });
    await log(pool, empresa, 'ACCESO_CREADO', correoNorm(b.correo) + ' ' + rol, actorDe(req.u));
    res.json({ ok: true, nuevo: r.nuevo, clave: r.clave });
  });

  // Para cuando la empresa lo pide directamente a Advantage
  consola.post('/pin', async (req, res) => {
    const { empresa, num } = req.body || {};
    const emp = String(empresa || '').toUpperCase();
    const { rows: [e] } = await pool.query('select nombre, apellidos, estatus from empleados where empresa_id = $1 and num = $2', [emp, String(num || '')]);
    if (!e) return res.status(404).json({ ok: false, mensaje: 'No encontré a esa persona.' });
    if (String(e.estatus).toLowerCase() !== 'activo') return res.status(409).json({ ok: false, mensaje: 'Esa persona está dada de baja.' });
    const pin = pinAleatorio(), salt = nuevaSal();
    await pool.query('update empleados set pin_hash = $3, salt = $4, intentos = 0, bloqueado_hasta = null where empresa_id = $1 and num = $2', [emp, String(num), await scrypt(pin, salt), salt]);
    await log(pool, emp, 'PIN_GENERADO', num, actorDe(req.u));
    res.json({ ok: true, nombre: (e.nombre + ' ' + e.apellidos).trim(), pin });
  });

  consola.post('/pines-faltantes', async (req, res) => {
    const emp = String((req.body || {}).empresa || '').toUpperCase();
    const { rows } = await pool.query("select num, nombre, apellidos from empleados where empresa_id = $1 and lower(estatus) = 'activo' and pin_hash is null order by num", [emp]);
    const lista = [];
    for (const e of rows) {
      const pin = pinAleatorio(), salt = nuevaSal();
      await pool.query('update empleados set pin_hash = $3, salt = $4 where empresa_id = $1 and num = $2', [emp, e.num, await scrypt(pin, salt), salt]);
      lista.push({ num: e.num, nombre: (e.nombre + ' ' + e.apellidos).trim(), pin });
    }
    await log(pool, emp, 'PINES_GENERADOS', lista.length + ' personas', actorDe(req.u));
    res.json({ ok: true, pines: lista });
  });

  // Mismo módulo de análisis, pero para cualquier empresa: /consola/e/CODIGO/...
  const porEmpresa = express.Router({ mergeParams: true });
  porEmpresa.use(async (req, res, next) => {
    const id = String(req.params.id || '').toUpperCase();
    if (!(await cargarEmpresa(pool, id))) return res.status(404).json({ ok: false, mensaje: MENSAJES.EMPRESA });
    req.scopeC = { empresa_id: id, todos: true, correo: '', actor: actorDe(req.u), puedeEditarReglas: true };
    next();
  });
  const scopeC = req => req.scopeC;
  porEmpresa.get('/jornadas', conScope(A.jornadas, scopeC));
  porEmpresa.get('/semana', conScope(A.semana, scopeC));
  porEmpresa.get('/asistencia.csv', conScope(A.csvAsistencia, scopeC));
  porEmpresa.get('/ajustes', conScope(A.ajustesLista, scopeC));
  porEmpresa.get('/marcas-dia', conScope(A.marcasDia, scopeC));
  porEmpresa.post('/ajuste', conScope(A.ajusteNuevo, scopeC));
  porEmpresa.post('/ajuste/resolver', conScope(A.ajusteResolver, scopeC));
  porEmpresa.get('/reglas', conScope(A.reglasGet, scopeC));
  porEmpresa.post('/reglas', conScope(A.reglasSet, scopeC));
  porEmpresa.get('/bitacora', conScope(A.bitacora, scopeC));
  consola.use('/e/:id', porEmpresa);
  consola.get('/resumen-hoy', async (req, res, next) => {
    try {
      const { rows } = await pool.query('select id from empresas order by creada desc'), out = {};
      for (const e of rows) out[e.id] = await A.resumenHoy({ empresa_id: e.id, todos: true, correo: '' });
      res.json({ ok: true, empresas: out });
    } catch (e) { next(e); }
  });

  app.use('/consola', consola);

  return { crearOActualizarUsuario };
};
