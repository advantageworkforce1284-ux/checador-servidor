const express = require('express');
const crypto = require('crypto');
const { types } = require('pg');
const { TIPOS, permitidas, decidir, distanciaM, MENSAJES, nombreTipo } = require('./logica');

types.setTypeParser(1082, v => v); // las fechas (date) se quedan como texto AAAA-MM-DD

// El PIN se guarda cifrado con sal propia y una clave secreta del servidor (PIN_PEPPER).
// Sin esa clave, aunque alguien copiara la base de datos no podría probar PIN.
const PEPPER = process.env.PIN_PEPPER || 'solo-para-pruebas';
const scrypt = (pin, salt) => new Promise((res, rej) =>
  crypto.scrypt(String(pin), String(salt) + PEPPER, 32, { N: 8192 }, (e, k) => (e ? rej(e) : res(k.toString('hex')))));
async function verificar(pin, salt, hash) {
  const a = Buffer.from(await scrypt(pin, salt), 'hex'), b = Buffer.from(String(hash), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const nuevaSal = () => crypto.randomBytes(16).toString('hex');
const pinAleatorio = () => String(crypto.randomInt(100000, 1000000));

function horaTxt(ts, tz) {
  return new Intl.DateTimeFormat('es-MX', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ts));
}
function csvCelda(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) v = v.toISOString();
  v = String(v);
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

function createApp({ pool, adminToken, allowedOrigin, defaultEmpresa, paginaUrl }) {
  paginaUrl = paginaUrl || 'https://advantageworkforce1284-ux.github.io/checador-web/';
  const app = express();
  app.set('trust proxy', true);

  app.use((req, res, next) => {
    res.set('Access-Control-Allow-Origin', allowedOrigin || '*');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
    res.set('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.get('/salud', async (req, res) => {
    try { await pool.query('select 1'); res.json({ ok: true, servicio: 'Advantage Checador digital' }); }
    catch (e) { res.status(500).json({ ok: false }); }
  });

  async function log(q, empresa, tipo, detalle, actor) {
    try { await q.query('insert into bitacora (empresa_id, tipo, detalle, actor) values ($1,$2,$3,$4)', [empresa || null, tipo, String(detalle || '').slice(0, 500), actor || null]); } catch (e) {}
  }

  async function cargarEmpresa(q, id) {
    const { rows } = await q.query('select * from empresas where id = $1', [id]);
    return rows[0] || null;
  }

  async function autenticar(emp, num, pin) {
    const { rows } = await pool.query('select * from empleados where empresa_id = $1 and num = $2', [emp.id, num]);
    if (!rows.length) { await scrypt(pin || '', 'relleno'); return { ok: false, codigo: 'CREDENCIALES' }; } // mismo tiempo que un intento real
    const e = rows[0];
    if (e.bloqueado_hasta && new Date(e.bloqueado_hasta) > new Date()) return { ok: false, codigo: 'BLOQUEADO' };
    if (!e.pin_hash || !(await verificar(pin || '', e.salt, e.pin_hash))) {
      const { rows: [r] } = await pool.query('update empleados set intentos = intentos + 1 where empresa_id = $1 and num = $2 returning intentos', [emp.id, num]);
      if (r.intentos >= 5) {
        await pool.query("update empleados set bloqueado_hasta = now() + interval '15 minutes', intentos = 0 where empresa_id = $1 and num = $2", [emp.id, num]);
        await log(pool, emp.id, 'BLOQUEO', num);
      }
      return { ok: false, codigo: 'CREDENCIALES' };
    }
    if (e.intentos > 0) await pool.query('update empleados set intentos = 0 where empresa_id = $1 and num = $2', [emp.id, num]);
    if (String(e.estatus).trim().toLowerCase() !== 'activo') return { ok: false, codigo: 'INACTIVO' };
    return { ok: true, e };
  }

  // Arma la respuesta que usa la página
  async function armarEstado(q, emp, e) {
    const { rows: [t] } = await q.query("select now() as ahora, (now() at time zone $1)::date::text as hoy", [emp.zona_horaria]);
    const ahora = new Date(t.ahora).getTime(), maxMs = emp.max_jornada_horas * 3600000;
    const { rows: ult } = await q.query('select tipo, ts, jornada_fecha from marcas where empresa_id = $1 and num = $2 order by ts desc limit 1', [emp.id, e.num]);
    const ultima = ult.length ? { tipo: ult[0].tipo, ms: new Date(ult[0].ts).getTime(), jornada: ult[0].jornada_fecha } : null;
    let perm = permitidas(ultima, ahora, maxMs);
    // Jornada terminada: no se ofrece otra entrada salvo que un supervisor la haya autorizado
    let cerrada = false;
    if (ultima && ultima.tipo === 'SALIDA' && !emp.permitir_reingreso && (ultima.jornada === t.hoy || ahora - ultima.ms < emp.horas_entre_jornadas * 3600000)) {
      const { rows: [au] } = await q.query('select 1 as x from autorizaciones where empresa_id = $1 and num = $2 and usada is null and caduca > now() limit 1', [emp.id, e.num]);
      cerrada = !au; if (cerrada) perm = [];
    }
    const abierta = !!(ultima && ultima.tipo !== 'SALIDA' && ahora - ultima.ms <= maxMs);
    const hoyJ = abierta ? ultima.jornada : t.hoy;
    const { rows: dia } = await q.query('select tipo, ts from marcas where empresa_id = $1 and num = $2 and jornada_fecha = $3 order by ts', [emp.id, e.num, hoyJ]);
    const av = String(e.aviso_version || '') === String(emp.aviso_version);
    return {
      ok: true,
      nombre: (e.nombre + ' ' + e.apellidos).trim(),
      empresa: emp.razon_social,
      permitidas: perm,
      jornada_cerrada: cerrada,
      marcas: dia.map(x => ({ tipo: x.tipo, hora: horaTxt(x.ts, emp.zona_horaria) })),
      requiere_aviso: !av,
      aviso_texto: av ? '' : emp.aviso_texto,
      medir_distancia: !!emp.medir_distancia,
      jornada_anterior_abierta: !!(ultima && ultima.tipo !== 'SALIDA' && ahora - ultima.ms > maxMs),
      _hoy: t.hoy, _ultima: ultima, _ahora: ahora
    };
  }
  const publico = o => { const x = { ...o }; delete x._hoy; delete x._ultima; delete x._ahora; return x; };

  async function aceptar(emp, e) {
    await pool.query('update empleados set aviso_version = $3, aviso_fecha = now() where empresa_id = $1 and num = $2', [emp.id, e.num, emp.aviso_version]);
    await log(pool, emp.id, 'AVISO_ACEPTADO', e.num + ' v' + emp.aviso_version);
    const { rows: [e2] } = await pool.query('select * from empleados where empresa_id = $1 and num = $2', [emp.id, e.num]);
    return publico(await armarEstado(pool, emp, e2));
  }

  async function marcar(emp, e, p, req) {
    if (String(e.aviso_version || '') !== String(emp.aviso_version)) return { ok: false, codigo: 'AVISO_PENDIENTE', mensaje: MENSAJES.AVISO_PENDIENTE };
    if (!TIPOS.includes(p.tipo)) return { ok: false, codigo: 'TIPO', mensaje: MENSAJES.TIPO };
    const lat = Number(p.lat), lng = Number(p.lng), acc = Number(p.precision);
    if (p.lat === null || p.lat === '' || p.lat === undefined || !isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { ok: false, codigo: 'UBICACION', mensaje: MENSAJES.UBICACION };
    if (!isFinite(acc) || acc > emp.precision_max_m) return { ok: false, codigo: 'PRECISION', mensaje: MENSAJES.PRECISION };
    const idem = String(p.idem || '').slice(0, 80);
    if (!idem) return { ok: false, codigo: 'ERROR', mensaje: MENSAJES.ERROR };
    const devId = String(p.dispositivo_id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);

    const c = await pool.connect();
    try {
      await c.query('begin');
      // Una sola marca a la vez por persona (otras personas no esperan)
      await c.query('select pg_advisory_xact_lock(hashtext($1))', [emp.id + ':' + e.num]);

      const { rows: rep } = await c.query('select tipo, ts from marcas where empresa_id = $1 and idem = $2', [emp.id, idem]);
      if (rep.length) {
        const st = await armarEstado(c, emp, e);
        await c.query('commit');
        return { ...publico(st), repetida: true, tipo_marcado: rep[0].tipo, hora_marcada: horaTxt(rep[0].ts, emp.zona_horaria) };
      }

      const st = await armarEstado(c, emp, e);
      const ultima = st._ultima, ahora = st._ahora;
      const d = decidir(ultima, p.tipo, ahora, emp.min_entre_marcas_seg * 1000, emp.max_jornada_horas * 3600000);
      let rechazo = null;
      const esReingresoPrevio = !!(p.tipo === 'ENTRADA' && ultima && ultima.tipo === 'SALIDA' && !emp.permitir_reingreso && (ultima.jornada === st._hoy || ahora - ultima.ms < emp.horas_entre_jornadas * 3600000));
      if (!d.ok && !(d.codigo === 'MUY_PRONTO' && esReingresoPrevio)) {
        rechazo = { codigo: d.codigo, mensaje: d.codigo === 'SECUENCIA' && ultima ? 'Ya registraste ' + nombreTipo(ultima.tipo) + ' a las ' + horaTxt(ultima.ms, emp.zona_horaria) + '.' : MENSAJES[d.codigo] };
      }
      // Regla: una sola entrada por ciclo de trabajo. Volver a entrar necesita la autorización previa de un supervisor (un solo uso).
      const esReingreso = !!(p.tipo === 'ENTRADA' && ultima && ultima.tipo === 'SALIDA' && (ultima.jornada === st._hoy || ahora - ultima.ms < emp.horas_entre_jornadas * 3600000));
      let autorizacionId = null;
      if (!rechazo && esReingreso && !emp.permitir_reingreso) {
        const { rows: [au] } = await c.query('select id from autorizaciones where empresa_id = $1 and num = $2 and usada is null and caduca > now() order by creada limit 1 for update', [emp.id, e.num]);
        if (au) autorizacionId = au.id; else rechazo = { codigo: 'REINGRESO', mensaje: MENSAJES.REINGRESO };
      }
      if (rechazo) {
        await c.query('commit');
        return { ...publico(st), ok: false, ...rechazo };
      }

      const jornada = p.tipo === 'ENTRADA' ? st._hoy : ultima.jornada;
      let dist = null, fuera = null;
      const banderas = [];
      if (emp.medir_distancia) {
        // La sede de la persona (hoja Sedes del Excel); si no la hay, la sede general de la empresa
        let sede = emp.sede_lat !== null && emp.sede_lng !== null ? { lat: emp.sede_lat, lng: emp.sede_lng, radio: emp.radio_m } : null;
        const { rows: [sd] } = await c.query('select lat, lng, radio_m from sedes where empresa_id = $1 and lower(nombre) = lower($2) and lat is not null and lng is not null', [emp.id, e.sede || '']);
        if (sd) sede = { lat: sd.lat, lng: sd.lng, radio: sd.radio_m || emp.radio_m };
        if (sede) { dist = distanciaM(lat, lng, sede.lat, sede.lng); fuera = dist > sede.radio; }
        else banderas.push('sin_sede_para_medir');
      }
      if (d.jornadaAnteriorAbierta) banderas.push('jornada_anterior_sin_salida');
      if (esReingreso) banderas.push(autorizacionId ? 'reingreso_autorizado' : 'reingreso_mismo_dia');
      if (devId) {
        const { rows: [otros] } = await c.query("select count(distinct num)::int as n from dispositivos where empresa_id = $1 and dispositivo_id = $2 and num <> $3 and ultima > now() - interval '30 days'", [emp.id, devId, e.num]);
        const { rows: [prev] } = await c.query('select count(*)::int as n, bool_or(dispositivo_id = $3) as este from dispositivos where empresa_id = $1 and num = $2', [emp.id, e.num, devId]);
        if (otros.n > 0) banderas.push('dispositivo_compartido');
        if (prev.n > 0 && !prev.este) banderas.push('dispositivo_nuevo');
        await c.query(`insert into dispositivos (empresa_id, num, dispositivo_id) values ($1,$2,$3)
                       on conflict (empresa_id, num, dispositivo_id) do update set ultima = now(), usos = dispositivos.usos + 1`, [emp.id, e.num, devId]);
      }
      const ins = await c.query(
        `insert into marcas (empresa_id, num, tipo, jornada_fecha, lat, lng, precision_m, dist_sede_m, fuera_de_zona, idem, dispositivo, dispositivo_id, ip, bandera)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning ts`,
        [emp.id, e.num, p.tipo, jornada, lat, lng, Math.round(acc), dist, fuera, idem, String(p.dispositivo || '').slice(0, 160), devId || null, String(req.get('x-forwarded-for') || (req.socket && req.socket.remoteAddress) || '').slice(0, 120) || null, banderas.join(',')]);
      if (autorizacionId) {
        await c.query('update autorizaciones set usada = now() where id = $1', [autorizacionId]);
        await log(c, emp.id, 'AUTORIZACION_USADA', e.num, e.num);
      }
      const st2 = await armarEstado(c, emp, e);
      await c.query('commit');
      return { ...publico(st2), tipo_marcado: p.tipo, hora_marcada: horaTxt(ins.rows[0].ts, emp.zona_horaria), fuera_de_zona: fuera === true };
    } catch (err) {
      try { await c.query('rollback'); } catch (x) {}
      if (err && err.code === '23505') { // la misma marca llegó dos veces al mismo tiempo
        const { rows: [e2] } = await pool.query('select * from empleados where empresa_id = $1 and num = $2', [emp.id, e.num]);
        const { rows: rep } = await pool.query('select tipo, ts from marcas where empresa_id = $1 and idem = $2', [emp.id, idem]);
        if (rep.length) return { ...publico(await armarEstado(pool, emp, e2)), repetida: true, tipo_marcado: rep[0].tipo, hora_marcada: horaTxt(rep[0].ts, emp.zona_horaria) };
      }
      throw err;
    } finally { c.release(); }
  }

  app.post('/api', express.text({ type: '*/*', limit: '20kb' }), async (req, res) => {
    const t0 = Date.now();
    let out;
    try {
      const p = JSON.parse(req.body || '{}');
      const empresaId = String(p.empresa || defaultEmpresa || '').trim();
      const emp = empresaId ? await cargarEmpresa(pool, empresaId) : null;
      if (!emp) out = { ok: false, codigo: 'EMPRESA', mensaje: MENSAJES.EMPRESA };
      else {
        const num = String(p.num || '').trim();
        const au = num ? await autenticar(emp, num, p.pin) : { ok: false, codigo: 'CREDENCIALES' };
        if (!au.ok) out = { ok: false, codigo: au.codigo, mensaje: MENSAJES[au.codigo] };
        else if (p.accion === 'estado') out = publico(await armarEstado(pool, emp, au.e));
        else if (p.accion === 'aceptar') out = await aceptar(emp, au.e);
        else if (p.accion === 'marcar') out = await marcar(emp, au.e, p, req);
        else out = { ok: false, codigo: 'ERROR', mensaje: MENSAJES.ERROR };
      }
    } catch (err) {
      console.error('ERROR', err);
      await log(pool, null, 'ERROR', err && err.stack || err);
      out = { ok: false, codigo: 'ERROR', mensaje: MENSAJES.ERROR };
    }
    out.ms_servidor = Date.now() - t0;
    res.json(out);
  });

  /* ============ Administración (con ADMIN_TOKEN) ============ */
  const admin = express.Router();
  admin.use(express.json({ limit: '5mb' }));
  admin.use((req, res, next) => {
    const t = String(req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!adminToken || t.length !== adminToken.length || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(adminToken))) return res.status(401).json({ ok: false, mensaje: 'No autorizado' });
    next();
  });

  admin.post('/empresa', async (req, res) => {
    const b = req.body || {};
    if (!b.id) return res.status(400).json({ ok: false, mensaje: 'Falta id' });
    const campos = ['razon_social', 'zona_horaria', 'medir_distancia', 'sede_lat', 'sede_lng', 'radio_m', 'precision_max_m', 'min_entre_marcas_seg', 'max_jornada_horas', 'permitir_reingreso', 'aviso_version', 'aviso_texto', 'retencion_meses', 'es_prueba', 'horas_entre_jornadas'];
    const usados = campos.filter(k => b[k] !== undefined);
    const existe = await cargarEmpresa(pool, b.id);
    if (existe) {
      if (usados.length) await pool.query(`update empresas set ${usados.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [b.id, ...usados.map(k => b[k])]);
    } else {
      if (!b.razon_social) return res.status(400).json({ ok: false, mensaje: 'Para crear la empresa falta razon_social' });
      const cols = ['id', ...usados], vals = [b.id, ...usados.map(k => b[k])];
      await pool.query(`insert into empresas (${cols.join(',')}) values (${cols.map((_, i) => '$' + (i + 1)).join(',')})`, vals);
    }
    res.json({ ok: true, creada: !existe });
  });

  admin.post('/empleados', async (req, res) => {
    const { empresa, empleados } = req.body || {};
    if (!empresa || !Array.isArray(empleados)) return res.status(400).json({ ok: false, mensaje: 'Faltan empresa y empleados' });
    if (!(await cargarEmpresa(pool, empresa))) return res.status(404).json({ ok: false, mensaje: MENSAJES.EMPRESA });
    const pins = [];
    for (const x of empleados) {
      const num = String(x.num || '').trim();
      if (!num) continue;
      try { await pool.query(
        `insert into empleados (empresa_id, num, nombre, apellidos, curp, puesto, sede, turno, tipo_jornada, comida, descanso, fecha_ingreso, supervisor, contacto, estatus)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         on conflict (empresa_id, num) do update set nombre=excluded.nombre, apellidos=excluded.apellidos, curp=excluded.curp, puesto=excluded.puesto, sede=excluded.sede, turno=excluded.turno,
           tipo_jornada=excluded.tipo_jornada, comida=excluded.comida, descanso=excluded.descanso, fecha_ingreso=excluded.fecha_ingreso, supervisor=excluded.supervisor, contacto=excluded.contacto, estatus=excluded.estatus`,
        [empresa, num, x.nombre || '', x.apellidos || '', x.curp || null, x.puesto || null, x.sede || null, x.turno || null, x.tipo_jornada || null, x.comida || null, x.descanso || null, x.fecha_ingreso || null, x.supervisor || null, x.contacto || null, x.estatus || 'activo']);
      } catch (e) { if (e && e.code === '23505') return res.status(409).json({ ok: false, mensaje: 'La CURP del empleado ' + num + ' ya está registrada con otro número.' }); throw e; }
      const { rows: [r] } = await pool.query('select pin_hash from empleados where empresa_id = $1 and num = $2', [empresa, num]);
      if (!r.pin_hash) {
        const pin = pinAleatorio(), salt = nuevaSal();
        await pool.query('update empleados set pin_hash = $3, salt = $4 where empresa_id = $1 and num = $2', [empresa, num, await scrypt(pin, salt), salt]);
        pins.push({ num, nombre: (x.nombre || '') + ' ' + (x.apellidos || ''), pin });
      }
    }
    await log(pool, empresa, 'EMPLEADOS_CARGADOS', empleados.length + ' filas, ' + pins.length + ' PIN nuevos');
    res.json({ ok: true, pins_nuevos: pins }); // los PIN solo se muestran aquí, una vez
  });

  admin.post('/pin', async (req, res) => {
    const { empresa, num, pin } = req.body || {};
    if (pin && !/^\d{6}$/.test(String(pin))) return res.status(400).json({ ok: false, mensaje: 'El PIN debe tener 6 números' });
    const nuevo = pin ? String(pin) : pinAleatorio(), salt = nuevaSal();
    const r = await pool.query('update empleados set pin_hash = $3, salt = $4, intentos = 0, bloqueado_hasta = null where empresa_id = $1 and num = $2', [empresa, String(num), await scrypt(nuevo, salt), salt]);
    if (!r.rowCount) return res.status(404).json({ ok: false, mensaje: 'No encontré ese empleado' });
    await log(pool, empresa, 'PIN_RESTABLECIDO', num);
    res.json({ ok: true, pin: nuevo });
  });

  async function csvMes(q, empresa, periodo) {
    if (!/^\d{4}-\d{2}$/.test(periodo)) throw new Error('periodo inválido');
    const ini = periodo + '-01';
    const { rows } = await q.query(
      `select id, empresa_id, num, tipo, jornada_fecha, ts, lat, lng, precision_m, dist_sede_m, fuera_de_zona, dispositivo_id, ip, bandera
       from marcas where empresa_id = $1 and jornada_fecha >= $2::date and jornada_fecha < ($2::date + interval '1 month') order by ts, id`, [empresa, ini]);
    const cols = ['id', 'empresa_id', 'num', 'tipo', 'jornada_fecha', 'ts', 'lat', 'lng', 'precision_m', 'dist_sede_m', 'fuera_de_zona', 'dispositivo_id', 'ip', 'bandera'];
    const csv = [cols.join(',')].concat(rows.map(r => cols.map(c => csvCelda(r[c])).join(','))).join('\n') + '\n';
    return { csv, filas: rows.length, huella: crypto.createHash('sha256').update(csv).digest('hex') };
  }

  admin.get('/marcas.csv', async (req, res) => {
    const { empresa, periodo } = req.query;
    const r = await csvMes(pool, String(empresa), String(periodo));
    res.type('text/csv').send(r.csv);
  });

  // 1) Genera el cierre del mes: el archivo y su huella. El archivo lo guardas y se lo entregas a la empresa.
  admin.post('/cierre', async (req, res) => {
    const { empresa, periodo } = req.body || {};
    const r = await csvMes(pool, String(empresa), String(periodo));
    await pool.query(`insert into cierres (empresa_id, periodo, filas, huella) values ($1,$2,$3,$4)
                      on conflict (empresa_id, periodo) do update set filas = excluded.filas, huella = excluded.huella, creado = now(), acuse = null`, [empresa, periodo, r.filas, r.huella]);
    res.json({ ok: true, filas: r.filas, huella: r.huella, csv: r.csv });
  });
  // 2) Registra que el archivo se entregó y está respaldado
  admin.post('/cierre/acuse', async (req, res) => {
    const { empresa, periodo } = req.body || {};
    const r = await pool.query('update cierres set acuse = now() where empresa_id = $1 and periodo = $2 and purgado is null', [empresa, periodo]);
    res.json({ ok: r.rowCount > 0 });
  });
  // 3) Limpieza: solo con acuse, plazo de retención cumplido y datos idénticos a los entregados
  admin.post('/purgar', async (req, res) => {
    const { empresa, periodo } = req.body || {};
    const emp = await cargarEmpresa(pool, String(empresa));
    if (!emp) return res.status(404).json({ ok: false, mensaje: MENSAJES.EMPRESA });
    const { rows: [ci] } = await pool.query('select * from cierres where empresa_id = $1 and periodo = $2', [empresa, periodo]);
    if (!ci) return res.status(409).json({ ok: false, mensaje: 'No hay cierre de ese periodo' });
    if (!ci.acuse) return res.status(409).json({ ok: false, mensaje: 'El cierre no tiene acuse de entrega' });
    if (ci.purgado) return res.status(409).json({ ok: false, mensaje: 'Ese periodo ya se limpió' });
    const { rows: [lim] } = await pool.query("select (($1 || '-01')::date + interval '1 month' + ($2 || ' months')::interval) <= now() as ok", [periodo, String(emp.retencion_meses)]);
    if (!lim.ok) return res.status(409).json({ ok: false, mensaje: 'Todavía no se cumple el plazo de retención (' + emp.retencion_meses + ' meses)' });
    const c = await pool.connect();
    try {
      await c.query('begin');
      const r = await csvMes(c, empresa, periodo);
      if (r.huella !== ci.huella) { await c.query('rollback'); return res.status(409).json({ ok: false, mensaje: 'Los datos cambiaron después del cierre; genera el cierre otra vez' }); }
      await c.query("select set_config('checador.purga', 'on', true)");
      const d = await c.query("delete from marcas where empresa_id = $1 and jornada_fecha >= ($2 || '-01')::date and jornada_fecha < (($2 || '-01')::date + interval '1 month')", [empresa, periodo]);
      await c.query('update cierres set purgado = now() where id = $1', [ci.id]);
      await log(c, empresa, 'PURGA', periodo + ' ' + d.rowCount + ' filas');
      await c.query('commit');
      res.json({ ok: true, borradas: d.rowCount });
    } catch (e) { try { await c.query('rollback'); } catch (x) {} throw e; } finally { c.release(); }
  });

  const panelMod = require('./panel')(app, { pool, express, scrypt, verificar, nuevaSal, pinAleatorio, log, cargarEmpresa, MENSAJES, horaTxt, paginaUrl });

  // Crea el primer acceso de Advantage (o cualquier acceso) con la clave de administrador del servidor. La contraseña temporal se muestra una sola vez.
  admin.post('/usuario', async (req, res) => {
    const b = req.body || {}, empresa = String(b.empresa || '').toUpperCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.correo || '').trim())) return res.status(400).json({ ok: false, mensaje: 'Correo no válido' });
    if (!['advantage', 'admin', 'supervisor'].includes(b.rol)) return res.status(400).json({ ok: false, mensaje: 'Rol no válido' });
    if (b.rol !== 'advantage' && !(await cargarEmpresa(pool, empresa))) return res.status(404).json({ ok: false, mensaje: MENSAJES.EMPRESA });
    const r = await panelMod.crearOActualizarUsuario(pool, { empresa: b.rol === 'advantage' ? 'ADVANTAGE' : empresa, correo: b.correo, nombre: b.nombre || '', rol: b.rol, puede_aprobar: b.rol !== 'supervisor' || b.puede_aprobar !== false });
    await log(pool, empresa || 'ADVANTAGE', 'ACCESO_CREADO_ADMIN', b.correo + ' ' + b.rol, 'ADMIN_TOKEN');
    res.json({ ok: true, nuevo: r.nuevo, clave: r.clave });
  });
  admin.post('/usuario/restablecer', async (req, res) => {
    const b = req.body || {};
    const { rows: [u] } = await pool.query('select id from usuarios_panel where upper(empresa_id) = $1 and correo = $2', [String(b.empresa || '').toUpperCase(), String(b.correo || '').trim().toLowerCase()]);
    if (!u) return res.status(404).json({ ok: false, mensaje: 'No encontré ese usuario' });
    const clave = (() => { const A = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < 8; i++) s += A[crypto.randomInt(A.length)]; return s.slice(0, 4) + '-' + s.slice(4); })();
    const salt = nuevaSal();
    await pool.query('update usuarios_panel set pass_hash = $2, salt = $3, debe_cambiar = true, intentos = 0, bloqueado_hasta = null where id = $1', [u.id, await scrypt(clave, salt), salt]);
    await pool.query('delete from sesiones where usuario_id = $1', [u.id]);
    res.json({ ok: true, clave });
  });

  app.use('/admin', admin);
  app.use((err, req, res, next) => { console.error(err); res.status(500).json({ ok: false, mensaje: MENSAJES.ERROR }); });
  return app;
}

module.exports = { createApp };
