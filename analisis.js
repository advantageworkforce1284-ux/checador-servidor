// Cálculo de jornadas (un solo lugar: panel, consola y CSV dan los mismos números), ajustes, reglas y bitácora.
const JD = { diurna: 480, nocturna: 420, mixta: 450 };
const SEM = { '2026': 48 * 60, '2027': 46 * 60 };
const TOPE_DOBLES = 9 * 60, TOPE_TRIPLES = 4 * 60, EXTRA_DIA = 4 * 60, MAX_DIA = 12 * 60, EXTRA_DIAS = 4;
const DEF = { anio: '2027', tipo: 'diurna', cMin: 30, cMax: 60, tol: 10 };
const CAMPOS = { ent: 'entrada', sc: 'salida a comida', rc: 'regreso de comida', sal: 'salida', inc: 'incidencia' };
const TIPO_DE = { ent: 'ENTRADA', sc: 'SALIDA_COMIDA', rc: 'REGRESO_COMIDA', sal: 'SALIDA' }, CAMPO_DE = { ENTRADA: 'ent', SALIDA_COMIDA: 'sc', REGRESO_COMIDA: 'rc', SALIDA: 'sal' };
const ORD = n => n + '.ª';
const DIAS_SEM = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const TEXTO_BITACORA = {
  ENTRADA_PANEL: 'Inició sesión', CLAVE_CAMBIADA: 'Cambió su contraseña', BLOQUEO_PANEL: 'Acceso bloqueado por intentos fallidos',
  DESCARGA_MARCAS: 'Descargó marcas', DESCARGA_PERSONAL: 'Descargó la lista de personal', DESCARGA_ASISTENCIA: 'Descargó asistencia',
  PIN_GENERADO: 'Generó un PIN', PIN_GENERADO_LOTE: 'Generó PIN en lote', PIN_RESTABLECIDO: 'Restableció un PIN',
  AUTORIZACION_REINGRESO: 'Autorizó volver a entrar', AUTORIZACION_USADA: 'Se usó una autorización de reingreso',
  EMPLEADO_ALTA: 'Dio de alta a una persona', EMPLEADO_CORREGIDO: 'Corrigió datos de una persona', EMPLEADO_BAJA: 'Dio de baja a una persona', EMPLEADO_REACTIVADO: 'Reactivó a una persona',
  AJUSTE_REGISTRADO: 'Registró un ajuste', AJUSTE_APROBADO: 'Aprobó un ajuste', AJUSTE_RECHAZADO: 'Rechazó un ajuste', REGLAS_CAMBIADAS: 'Cambió las reglas',
  EMPLEADOS_CARGADOS: 'Cargó personal desde Excel', ACCESO_CREADO: 'Creó un acceso al panel', BLOQUEO: 'Persona bloqueada por PIN incorrecto'
};

const f2 = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null;
const quitaAcentos = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const hhmm = m => m == null ? '' : String(((Math.floor(m / 60) % 24) + 24) % 24).padStart(2, '0') + ':' + String(((m % 60) + 60) % 60).padStart(2, '0');
function dur(m) { if (m == null) return '—'; const h = Math.floor(Math.abs(m) / 60), x = Math.abs(m) % 60; return h ? (x ? h + ' h ' + x + ' min' : h + ' h') : x + ' min'; }

function partes(ts, tz) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = {}; f.formatToParts(new Date(ts)).forEach(x => { p[x.type] = x.value; });
  return p;
}
// Minutos desde la medianoche local de la fecha de la jornada (pasa de 1440 si la jornada cruza la medianoche)
function minDesde(ts, tz, fecha) {
  const p = partes(ts, tz), loc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute), [y, m, d] = fecha.split('-').map(Number);
  return Math.round((loc - Date.UTC(y, m - 1, d)) / 60000);
}
const sumaDias = (fecha, n) => { const [y, m, d] = fecha.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const diaSemana = fecha => { const [y, m, d] = fecha.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const lunesDe = fecha => sumaDias(fecha, -((diaSemana(fecha) + 6) % 7));
const horaAMin = h => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(h || '')); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
function diasDescanso(txt) {
  const t = quitaAcentos(txt), r = DIAS_SEM.map((n, i) => t.includes(n) ? i : -1).filter(i => i >= 0);
  return r.length ? r : [0]; // sin dato: se toma el domingo
}
function reglasDe(emp) {
  // Valores iniciales: los de la hoja Empresa del Excel (si los llenaron); lo que el administrador guarde en Reglas manda sobre ellos
  const f = emp.ficha || {}, ini = Object.assign({}, DEF), ent = v => { const n = parseInt(String(v === undefined || v === null ? '' : v).trim(), 10); return Number.isInteger(n) && n >= 0 ? n : null; };
  if (ent(f.tolerancia_entrada_min) !== null && ent(f.tolerancia_entrada_min) <= 120) ini.tol = ent(f.tolerancia_entrada_min);
  if (ent(f.comida_max_min) !== null && ent(f.comida_max_min) >= 1 && ent(f.comida_max_min) <= 240) ini.cMax = Math.max(ent(f.comida_max_min), ini.cMin);
  const r = Object.assign({}, ini, emp.reglas || {});
  r.radio = emp.radio_m;
  return r;
}

// Modelo de un día a partir de las marcas: entrada, comida, salida e interrupciones (salió y volvió a entrar con permiso).
// Los ajustes aprobados corrigen la hora de una marca concreta (marca_id) o agregan una marca que faltó; la marca original no se toca.
function modeloDia(marcas, tz, fecha, ajs) {
  const mm = marcas.map(m => ({ id: m.id || null, t: m.tipo, min: minDesde(m.ts, tz, fecha), m }));
  let ajustada = false;
  (ajs || []).filter(a => a.estado === 'aprobado' && a.campo !== 'inc').forEach(a => {
    ajustada = true;
    const x = a.marca_id ? mm.find(k => k.id === a.marca_id) : null;
    if (x) { x.min = a.valor_min; x.aj = true; } else mm.push({ id: null, t: TIPO_DE[a.campo], min: a.valor_min, m: { ts: null, bandera: '' }, aj: true });
  });
  mm.sort((p, q) => p.min - q.min);
  const ent = mm.find(x => x.t === 'ENTRADA'), scm = mm.find(x => x.t === 'SALIDA_COMIDA');
  const rcm = scm ? mm.find(x => x.t === 'REGRESO_COMIDA' && x.min >= scm.min) : null;
  const ultima = mm.length ? mm[mm.length - 1] : null;
  let inter = 0, comidaTotal = 0;
  for (let i = 0; i < mm.length - 1; i++) {
    if (mm[i].t === 'SALIDA' && mm[i + 1].t === 'ENTRADA') inter += mm[i + 1].min - mm[i].min;
    if (mm[i].t === 'SALIDA_COMIDA' && mm[i + 1].t === 'REGRESO_COMIDA') comidaTotal += mm[i + 1].min - mm[i].min;
  }
  const banderas = new Set(); marcas.forEach(m => String(m.bandera || '').split(',').filter(Boolean).forEach(b => banderas.add(b)));
  const e0 = marcas.find(m => m.tipo === 'ENTRADA');
  return {
    hay: mm.length > 0, ent: ent ? ent.min : null, sc: scm ? scm.min : null, rc: rcm ? rcm.min : null,
    sal: ultima && ultima.t === 'SALIDA' ? ultima.min : null, ultimaTipo: ultima ? ultima.t : null, ultimoMs: ultima && ultima.m.ts ? new Date(ultima.m.ts).getTime() : 0,
    inter, comidaTotal, banderas, dist: e0 && e0.dist_sede_m != null ? e0.dist_sede_m : null, fuera: marcas.some(m => m.fuera_de_zona === true),
    lat: e0 ? e0.lat : null, lng: e0 ? e0.lng : null, ajustada, lista: mm
  };
}

function calcularDia(ctx, e, fecha, marcas, ajustes, usarAj) {
  const { reglas: c, tz, hoy, ahoraMs, maxMs, turnos, sedes, emp } = ctx;
  const md = modeloDia(marcas, tz, fecha, usarAj ? ajustes : []);
  const { ent, sc, rc, sal } = md;
  const aprob = ajustes.filter(a => a.estado === 'aprobado'), ajustada = md.ajustada;
  const dentro = /dentro/.test(quitaAcentos(e.comida));
  const tipo = JD[quitaAcentos(e.tipo_jornada)] ? quitaAcentos(e.tipo_jornada) : c.tipo, jd = JD[tipo];
  const tnt = turnos[String(e.turno || '').toLowerCase()];
  const prog = tnt && tnt.entrada != null ? tnt.entrada : null;
  const sede = sedes[String(e.sede || '').toLowerCase()] || null;
  const o = {
    num: e.num, nombre: (e.nombre + ' ' + e.apellidos).trim(), puesto: e.puesto || '', curp: e.curp || '', fecha, prog, dentro, tipo, jd,
    ent, sc, rc, sal, inc: [], ajustada, marcas: md.lista.map(k => ({ t: k.t, min: k.min, aj: !!k.aj })), dist: md.dist, radio: sede && sede.radio_m ? sede.radio_m : emp.radio_m,
    ajustes: ajustes.map(a => ({ id: a.id, campo: a.campo, marca_id: a.marca_id || null, valor_min: a.valor_min, valor_txt: a.valor_txt, estado: a.estado, motivo: a.motivo, por: a.por }))
  };
  if (md.lat != null && sede && sede.lat != null) {
    const dx = (md.lng - sede.lng) * Math.cos(sede.lat * Math.PI / 180), dy = md.lat - sede.lat; o.ang = Math.atan2(-dy, dx);
  } else o.ang = null;
  const justificada = aprob.find(a => a.campo === 'inc');
  if (!md.hay && ent == null) {
    o.falta = true;
    o.inc.push(justificada ? { t: 'Falta justificada', k: 'info', l: '' } : { t: 'Falta', k: 'bad', l: 'Sin registro' });
    return o;
  }
  if (justificada) o.inc.push({ t: justificada.valor_txt || 'Incidencia justificada', k: 'info', l: '' });
  // ¿La jornada sigue abierta? Solo si es de hoy (o reciente) y no ha pasado el máximo de horas
  const abierta = md.hay && md.ultimaTipo !== 'SALIDA' && sal == null && ahoraMs - md.ultimoMs <= maxMs && fecha >= sumaDias(hoy, -1);
  o.en_curso = abierta;
  // Si salió y volvió a entrar (con permiso) y comió en cada ciclo, se suman todas las comidas
  o.comida = md.comidaTotal > 0 ? md.comidaTotal : null;
  o.interrupciones = md.inter;
  o.bruto = sal != null && ent != null ? sal - ent - md.inter : null;
  const tarde = prog != null && ent != null ? ent - prog : 0;
  if (tarde > c.tol) { o.tarde = tarde; o.inc.push({ t: 'Retardo ' + tarde + ' min', k: 'warn', l: 'Política' }); }
  if (md.banderas.has('dispositivo_compartido')) o.inc.push({ t: 'Dispositivo compartido', k: 'warn', l: 'Seguridad' });
  if (md.banderas.has('reingreso_autorizado')) o.inc.push({ t: 'Reingreso autorizado', k: 'info', l: '' });
  if (md.fuera) o.inc.push({ t: 'Fuera de zona' + (md.dist != null ? ' (' + md.dist + ' m)' : ''), k: 'warn', l: 'Política' });
  if (abierta) { o.efectivo = null; o.ord = null; o.extra = 0; o.inc.push({ t: 'Jornada en curso', k: 'info', l: '' }); return o; }
  if (sal == null) { o.inc.push({ t: 'Sin marca de salida', k: 'bad', l: 'Registro' }); o.efectivo = null; o.ord = null; o.extra = 0; return o; }
  if (o.comida == null && o.bruto > 360 && !dentro) o.inc.push({ t: 'Comida sin marcar', k: 'warn', l: 'Registro' });
  o.efectivo = o.bruto - (dentro ? 0 : (o.comida || 0));
  o.ord = Math.min(o.efectivo, jd); o.extra = Math.max(0, o.efectivo - jd);
  if (o.comida != null) {
    if (o.comida > c.cMax) { o.excComida = o.comida - c.cMax; o.inc.push({ t: 'Comida excedida +' + o.excComida + ' min', k: 'warn', l: 'Política' }); }
    if (o.comida < c.cMin && o.bruto > 360) o.inc.push({ t: 'Comida de ' + o.comida + ' min (mín. ' + c.cMin + ')', k: 'bad', l: 'Ley' });
  }
  if (o.extra > EXTRA_DIA) o.inc.push({ t: 'Extra de ' + dur(o.extra) + ' en el día (máx. 4 h)', k: 'bad', l: 'Ley' });
  if (o.efectivo > MAX_DIA) o.inc.push({ t: 'Jornada de ' + dur(o.efectivo) + ' (máx. 12 h)', k: 'bad', l: 'Ley' });
  else if (o.extra > 0 && o.extra <= EXTRA_DIA) o.inc.push({ t: 'Extra ' + dur(o.extra), k: 'info', l: '' });
  return o;
}

function resumenSemana(filas, c) {
  const rs = filas.filter(x => !x.falta && x.efectivo != null);
  const total = rs.reduce((s, x) => s + x.efectivo, 0), dia = rs.reduce((s, x) => s + x.extra, 0);
  const lim = SEM[c.anio] || SEM['2027'], porSem = Math.max(0, total - lim);
  const extra = Math.max(dia, porSem), dob = Math.min(extra, TOPE_DOBLES), tri = extra - dob;
  const dias = rs.filter(x => x.extra > 0).length, al = [];
  if (dias > EXTRA_DIAS) al.push({ t: 'Extra en ' + dias + ' días (máx. 4)', k: 'bad', l: 'Ley' });
  if (tri > TOPE_TRIPLES) al.push({ t: 'Triples ' + dur(tri) + ' (máx. 4 h)', k: 'bad', l: 'Ley' });
  else if (tri > 0) al.push({ t: 'Triples ' + dur(tri), k: 'warn', l: 'Pago al 200 % más' });
  if (porSem > 0 && dia < porSem) al.push({ t: 'Excede ' + dur(porSem) + ' el límite semanal de ' + lim / 60 + ' h', k: 'warn', l: 'Ley' });
  return { total, ord: total - extra, extra, dob, tri, dias, lim, al, n: rs.length };
}

module.exports = function montar(ctx0) {
  const { pool, cargarEmpresa, log, csv, enviarCsv } = ctx0;
  const fallo = (res, status, mensaje) => res.status(status).json({ ok: false, mensaje });

  async function cargar(sc, desde, hasta, { usarAj, num } = {}) {
    const emp = await cargarEmpresa(pool, sc.empresa_id);
    const reglas = reglasDe(emp), tz = emp.zona_horaria;
    const { rows: gente } = await pool.query(
      `select num, nombre, apellidos, curp, puesto, sede, turno, tipo_jornada, comida, descanso, fecha_ingreso::text as ingreso, estatus, supervisor
       from empleados where empresa_id = $1 and ($2::boolean or lower(supervisor) = $3) and ($4::text is null or num = $4) order by apellidos, nombre, num`,
      [sc.empresa_id, sc.todos, sc.correo, num || null]);
    const nums = gente.map(g => g.num);
    const [{ rows: marcas }, { rows: ajs }, { rows: tn }, { rows: sd }, { rows: [t] }] = await Promise.all([
      pool.query('select id, num, tipo, ts, jornada_fecha::text as fecha, dist_sede_m, fuera_de_zona, bandera, lat, lng from marcas where empresa_id = $1 and jornada_fecha between $2::date and $3::date and num = any($4) order by ts', [sc.empresa_id, desde, hasta, nums]),
      pool.query('select *, fecha::text as fecha_t from ajustes where empresa_id = $1 and fecha between $2::date and $3::date and num = any($4) order by id', [sc.empresa_id, desde, hasta, nums]),
      pool.query('select nombre, entrada from turnos where empresa_id = $1', [sc.empresa_id]),
      pool.query('select nombre, lat, lng, radio_m from sedes where empresa_id = $1', [sc.empresa_id]),
      pool.query("select (now() at time zone $1)::date::text as hoy, now() as ahora", [tz])
    ]);
    const turnos = {}; tn.forEach(x => { turnos[String(x.nombre).toLowerCase()] = { entrada: horaAMin(x.entrada) }; });
    const sedes = {}; sd.forEach(x => { sedes[String(x.nombre).toLowerCase()] = x; });
    const ctx = { reglas, tz, hoy: t.hoy, ahoraMs: new Date(t.ahora).getTime(), maxMs: emp.max_jornada_horas * 3600000, turnos, sedes, emp };
    const mPor = {}; marcas.forEach(m => { (mPor[m.num + '|' + m.fecha] = mPor[m.num + '|' + m.fecha] || []).push(m); });
    const aPor = {}; ajs.forEach(a => { const k = a.num + '|' + a.fecha_t; (aPor[k] = aPor[k] || []).push(a); });
    const filas = [], personas = [];
    const fechas = []; for (let d = desde; d <= hasta; d = sumaDias(d, 1)) fechas.push(d);
    for (const e of gente) {
      const activo = String(e.estatus).toLowerCase() === 'activo';
      const propios = fechas.filter(d => mPor[e.num + '|' + d] || aPor[e.num + '|' + d]);
      if (!activo && !propios.length) continue;
      const tnt = turnos[String(e.turno || '').toLowerCase()];
      personas.push({ num: e.num, nombre: (e.nombre + ' ' + e.apellidos).trim(), puesto: e.puesto || '', curp: e.curp || '', prog: tnt ? tnt.entrada : null, dentro: /dentro/.test(quitaAcentos(e.comida)), estatus: e.estatus });
      const desc = diasDescanso(e.descanso);
      for (const d of fechas) {
        const ms = mPor[e.num + '|' + d] || [], as = aPor[e.num + '|' + d] || [];
        if (!ms.length && !as.length) {
          // Sin marcas: solo es falta en un día pasado, laborable, después del ingreso y mientras la persona está activa
          if (!activo || d >= t.hoy || desc.includes(diaSemana(d)) || (e.ingreso && d < e.ingreso)) continue;
        }
        filas.push(calcularDia(ctx, e, d, ms, as, usarAj));
      }
    }
    return { emp, reglas, filas, personas, hoy: t.hoy, tz, gente };
  }

  function rango(req, maxDias) {
    const desde = f2(req.query.desde), hasta = f2(req.query.hasta) || desde;
    if (!desde) return { error: 'Indica desde qué fecha.' };
    if (hasta < desde) return { error: 'La fecha final no puede ser antes de la inicial.' };
    if ((Date.parse(hasta) - Date.parse(desde)) / 86400000 > maxDias) return { error: 'Pide un máximo de ' + (maxDias + 1) + ' días a la vez.' };
    return { desde, hasta };
  }

  const H = {};
  H.jornadas = async (req, res, sc) => {
    const r = rango(req, 35); if (r.error) return fallo(res, 400, r.error);
    const d = await cargar(sc, r.desde, r.hasta, { usarAj: req.query.ajustes === '1' });
    res.json({ ok: true, desde: r.desde, hasta: r.hasta, hoy: d.hoy, reglas: d.reglas, personas: d.personas, jornadas: d.filas, empresa: { razon: d.emp.razon_social, rfc: (d.emp.ficha && d.emp.ficha.rfc) || '', zona: d.tz } });
  };

  H.semana = async (req, res, sc) => {
    const fecha = f2(req.query.fecha); if (!fecha) return fallo(res, 400, 'Indica la fecha.');
    const desde = lunesDe(fecha), hasta = sumaDias(desde, 6);
    const d = await cargar(sc, desde, hasta, { usarAj: req.query.ajustes === '1' });
    const filas = d.personas.map(p => ({ num: p.num, nombre: p.nombre, ...resumenSemana(d.filas.filter(x => x.num === p.num), d.reglas) }));
    res.json({ ok: true, desde, hasta, reglas: d.reglas, personas: filas });
  };

  H.csvAsistencia = async (req, res, sc) => {
    const r = rango(req, 92); if (r.error) return fallo(res, 400, r.error);
    const d = await cargar(sc, r.desde, r.hasta, { usarAj: req.query.ajustes === '1', num: req.query.num ? String(req.query.num) : null });
    const cols = ['Razón social', 'RFC', 'Número', 'Nombre', 'CURP', 'Puesto', 'Fecha', 'Hora de inicio', 'Salida a comida', 'Regreso de comida', 'Hora de término', 'Descanso (min)', 'Tiempo efectivo (h)', 'Horas ordinarias', 'Horas extraordinarias', 'Incidencias', 'Distancia a sede (m)', 'Ajustes (aparte)'];
    const h = v => v == null ? '' : (v / 60).toFixed(2);
    const filas = d.filas.map(x => [d.emp.razon_social, (d.emp.ficha && d.emp.ficha.rfc) || '', x.num, x.nombre, x.curp, x.puesto, x.fecha, hhmm(x.ent), hhmm(x.sc), hhmm(x.rc), hhmm(x.sal),
      x.comida == null ? '' : x.comida, h(x.efectivo), h(x.ord), x.extra == null ? '' : h(x.extra),
      x.inc.filter(i => i.k !== 'info' || /Falta/.test(i.t)).map(i => i.t).join('; '), x.dist == null ? '' : x.dist,
      x.ajustes.map(a => CAMPOS[a.campo] + ' ' + (a.campo === 'inc' ? a.valor_txt : hhmm(a.valor_min)) + ' (' + a.estado + '): ' + a.motivo).join(' | ')]);
    await log(pool, sc.empresa_id, 'DESCARGA_ASISTENCIA', r.desde + ' a ' + r.hasta + ' (' + filas.length + ' filas)', sc.actor);
    enviarCsv(res, 'asistencia_' + sc.empresa_id + '_' + r.desde + '_a_' + r.hasta + '.csv', csv(cols, filas));
  };

  /* ---------- Ajustes ---------- */
  const SELMARCA = 'select id, tipo, ts, bandera, dist_sede_m, fuera_de_zona, lat, lng from marcas where empresa_id = $1 and num = $2 and jornada_fecha = $3 order by ts';
  // Etiqueta de una marca dentro de su día: "Entrada", "2.ª Entrada"…
  const NOMBRE = { ENTRADA: 'Entrada', SALIDA_COMIDA: 'Salida a comida', REGRESO_COMIDA: 'Regreso de comida', SALIDA: 'Salida' };
  function etiquetar(lista) {
    const tot = {}, vis = {}; lista.forEach(x => { tot[x.tipo] = (tot[x.tipo] || 0) + 1; });
    return lista.map(x => { vis[x.tipo] = (vis[x.tipo] || 0) + 1; return { ...x, ord: vis[x.tipo], etiqueta: (tot[x.tipo] > 1 ? ORD(vis[x.tipo]) + ' ' : '') + NOMBRE[x.tipo] }; });
  }

  // Las marcas de una persona en un día, para elegir cuál corregir
  H.marcasDia = async (req, res, sc) => {
    const fecha = f2(req.query.fecha), e = await personaDelAlcance(sc, req.query.num);
    if (!e || !fecha) return fallo(res, 404, 'No encontré a esa persona.');
    const emp = await cargarEmpresa(pool, sc.empresa_id), { rows } = await pool.query(SELMARCA, [sc.empresa_id, e.num, fecha]);
    res.json({ ok: true, marcas: etiquetar(rows.map(m => ({ id: m.id, tipo: m.tipo, min: minDesde(m.ts, emp.zona_horaria, fecha) }))) });
  };

  H.ajustesLista = async (req, res, sc) => {
    const emp = await cargarEmpresa(pool, sc.empresa_id), tz = emp.zona_horaria;
    const { rows } = await pool.query(
      `select a.*, a.fecha::text as fecha_t, e.nombre, e.apellidos from ajustes a join empleados e on e.empresa_id = a.empresa_id and e.num = a.num
       where a.empresa_id = $1 and ($2::boolean or lower(e.supervisor) = $3) and a.fecha >= (now() at time zone $4)::date - 90 order by a.fecha desc, a.id desc limit 300`, [sc.empresa_id, sc.todos, sc.correo, tz]);
    const dias = {}, out = [];
    for (const a of rows) {
      let original = null, etiqueta = CAMPOS[a.campo].charAt(0).toUpperCase() + CAMPOS[a.campo].slice(1), accion = a.campo === 'inc' ? 'incidencia' : 'agregar';
      if (a.campo !== 'inc') {
        const k = a.num + '|' + a.fecha_t;
        if (!dias[k]) { const { rows: ms } = await pool.query(SELMARCA, [sc.empresa_id, a.num, a.fecha_t]); dias[k] = etiquetar(ms.map(m => ({ id: m.id, tipo: m.tipo, min: minDesde(m.ts, tz, a.fecha_t) }))); }
        const m = a.marca_id ? dias[k].find(x => x.id === a.marca_id) : null;
        if (m) { original = m.min; etiqueta = m.etiqueta; accion = 'corregir'; } else etiqueta += ' (faltaba)';
      }
      out.push({ id: a.id, num: a.num, nombre: (a.nombre + ' ' + a.apellidos).trim(), fecha: a.fecha_t, campo: a.campo, etiqueta, accion, original, valor_min: a.valor_min, valor_txt: a.valor_txt, motivo: a.motivo, por: a.por, creado: a.creado, estado: a.estado, resuelto_por: a.resuelto_por, resuelto_en: a.resuelto_en });
    }
    res.json({ ok: true, ajustes: out });
  };

  async function personaDelAlcance(sc, num) {
    const { rows: [e] } = await pool.query('select num, nombre, apellidos from empleados where empresa_id = $1 and num = $2 and ($3::boolean or lower(supervisor) = $4)', [sc.empresa_id, String(num || ''), sc.todos, sc.correo]);
    return e || null;
  }

  H.ajusteNuevo = async (req, res, sc) => {
    const b = req.body || {}, fecha = f2(b.fecha);
    const e = await personaDelAlcance(sc, b.num); if (!e) return fallo(res, 404, 'No encontré a esa persona en tu equipo.');
    if (!fecha) return fallo(res, 400, 'Elige el día.');
    const motivo = String(b.motivo || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (motivo.length < 5) return fallo(res, 400, 'Escribe el motivo del ajuste (qué pasó y quién lo confirmó). Es obligatorio.');
    const emp = await cargarEmpresa(pool, sc.empresa_id);
    const { rows: [t] } = await pool.query("select (now() at time zone $1)::date::text as hoy", [emp.zona_horaria]);
    if (fecha > t.hoy) return fallo(res, 400, 'No se puede ajustar un día que todavía no llega.');
    const { rows: ms } = await pool.query(SELMARCA, [sc.empresa_id, e.num, fecha]);
    let campo = String(b.campo || ''), marcaId = null, marca = null;
    if (b.marca_id) {
      marca = ms.find(m => m.id === String(b.marca_id));
      if (!marca) return fallo(res, 404, 'Esa marca no es de esa persona en ese día.');
      marcaId = marca.id; campo = CAMPO_DE[marca.tipo];
    }
    if (!CAMPOS[campo]) return fallo(res, 400, 'Elige qué quieres ajustar.');
    let valor = null, txt = null;
    if (campo === 'inc') { txt = String(b.texto || '').replace(/\s+/g, ' ').trim().slice(0, 120); if (!txt) return fallo(res, 400, 'Escribe la incidencia (por ejemplo: Permiso con goce autorizado).'); }
    else {
      valor = horaAMin(b.hora); if (valor == null) return fallo(res, 400, 'Escribe la hora correcta (por ejemplo 17:05).');
      // Si la jornada cruza la medianoche, la hora cae al día siguiente
      const primera = ms.length ? minDesde(ms[0].ts, emp.zona_horaria, fecha) : null, esPrimera = marca && ms[0].id === marca.id;
      if (campo !== 'ent' && !esPrimera && primera != null && valor < primera) valor += 1440;
      if (marca && campo === 'ent' && !esPrimera && primera != null && valor < primera) valor += 1440;
    }
    const { rows: [n] } = await pool.query('insert into ajustes (empresa_id, num, fecha, campo, marca_id, valor_min, valor_txt, motivo, por) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id', [sc.empresa_id, e.num, fecha, campo, marcaId, valor, txt, motivo, sc.actor]);
    const que = marca ? etiquetar(ms.map(m => ({ id: m.id, tipo: m.tipo }))).find(x => x.id === marca.id).etiqueta.toLowerCase() : CAMPOS[campo] + ' (faltaba)';
    await log(pool, sc.empresa_id, 'AJUSTE_REGISTRADO', e.num + ' ' + fecha + ' ' + que + ' ' + (campo === 'inc' ? txt : hhmm(valor)) + ': ' + motivo, sc.actor);
    res.json({ ok: true, id: n.id });
  };

  H.ajusteResolver = async (req, res, sc) => {
    const b = req.body || {}, accion = b.accion === 'rechazar' ? 'rechazado' : b.accion === 'aprobar' ? 'aprobado' : null;
    if (!accion) return fallo(res, 400, 'Acción no válida.');
    const { rows: [a] } = await pool.query('select *, fecha::text as fecha_t from ajustes where empresa_id = $1 and id = $2', [sc.empresa_id, Number(b.id) || 0]);
    if (!a || !(await personaDelAlcance(sc, a.num))) return fallo(res, 404, 'No encontré ese ajuste.');
    if (a.estado !== 'pendiente') return fallo(res, 409, 'Ese ajuste ya estaba ' + a.estado + '.');
    await pool.query('update ajustes set estado = $2, resuelto_por = $3, resuelto_en = now() where id = $1', [a.id, accion, sc.actor]);
    await log(pool, sc.empresa_id, accion === 'aprobado' ? 'AJUSTE_APROBADO' : 'AJUSTE_RECHAZADO', a.num + ' ' + a.fecha_t + ' ' + CAMPOS[a.campo], sc.actor);
    res.json({ ok: true });
  };

  /* ---------- Reglas ---------- */
  H.reglasGet = async (req, res, sc) => {
    const emp = await cargarEmpresa(pool, sc.empresa_id);
    res.json({ ok: true, reglas: reglasDe(emp), por_defecto: Object.assign({}, DEF, { radio: 150 }), editable: sc.puedeEditarReglas });
  };
  H.reglasSet = async (req, res, sc) => {
    if (!sc.puedeEditarReglas) return fallo(res, 403, 'Solo el administrador de la empresa puede cambiar las reglas.');
    const b = req.body || {}, emp = await cargarEmpresa(pool, sc.empresa_id), antes = reglasDe(emp);
    const n = { anio: String(b.anio), tipo: String(b.tipo), cMin: Number(b.cMin), cMax: Number(b.cMax), tol: Number(b.tol), radio: Number(b.radio) };
    if (!SEM[n.anio]) return fallo(res, 400, 'El año debe ser 2026 o 2027.');
    if (!JD[n.tipo]) return fallo(res, 400, 'Tipo de jornada no válido.');
    const ent = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
    if (!ent(n.cMin, 0, 180) || !ent(n.cMax, 1, 240) || n.cMax < n.cMin) return fallo(res, 400, 'Revisa los minutos de comida: el máximo no puede ser menor que el mínimo.');
    if (!ent(n.tol, 0, 120)) return fallo(res, 400, 'La tolerancia de entrada va de 0 a 120 minutos.');
    if (!ent(n.radio, 10, 5000)) return fallo(res, 400, 'El radio de la sede va de 10 a 5000 metros.');
    await pool.query('update empresas set reglas = $2, radio_m = $3 where id = $1', [sc.empresa_id, JSON.stringify({ anio: n.anio, tipo: n.tipo, cMin: n.cMin, cMax: n.cMax, tol: n.tol }), n.radio]);
    const cambios = Object.keys(n).filter(k => String(antes[k]) !== String(n[k])).map(k => k + ' ' + antes[k] + ' → ' + n[k]);
    await log(pool, sc.empresa_id, 'REGLAS_CAMBIADAS', cambios.join('; ') || 'sin cambios', sc.actor);
    res.json({ ok: true, reglas: n });
  };

  /* ---------- Bitácora ---------- */
  H.bitacora = async (req, res, sc) => {
    const emp = await cargarEmpresa(pool, sc.empresa_id);
    const { rows } = await pool.query(
      `select to_char(ts at time zone $2, 'YYYY-MM-DD HH24:MI') as cuando, coalesce(actor, '') as actor, tipo, coalesce(detalle, '') as detalle
       from bitacora where empresa_id = $1 and ($3::boolean or lower(actor) like $4 or lower(actor) = $5) and tipo <> 'ERROR' order by ts desc, id desc limit 300`,
      [sc.empresa_id, emp.zona_horaria, sc.todos, sc.correo + ' (%', sc.correo]);
    res.json({ ok: true, filas: rows.map(r => ({ cuando: r.cuando, quien: r.actor.replace(/ \((admin|supervisor|advantage)\)$/, ''), que: (TEXTO_BITACORA[r.tipo] || r.tipo) + (r.detalle && !/^(ENTRADA_PANEL|CLAVE_CAMBIADA)$/.test(r.tipo) ? ': ' + r.detalle : '') })) });
  };

  // Una línea por empresa para la consola: cómo va hoy
  H.resumenHoy = async sc => {
    const emp = await cargarEmpresa(pool, sc.empresa_id);
    const { rows: [t] } = await pool.query("select (now() at time zone $1)::date::text as hoy", [emp.zona_horaria]);
    const d = await cargar(sc, t.hoy, t.hoy, {});
    const rs = d.filas.filter(x => !x.falta);
    return {
      hoy: t.hoy, activos: d.personas.filter(p => String(p.estatus).toLowerCase() === 'activo').length, presentes: rs.length, en_curso: rs.filter(x => x.en_curso).length,
      retardos: rs.filter(x => x.tarde).length, sin_salida: rs.filter(x => x.inc.some(i => i.t === 'Sin marca de salida')).length,
      alertas_ley: rs.reduce((s, x) => s + x.inc.filter(i => i.l === 'Ley').length, 0)
    };
  };

  return H;
};
module.exports.calcularDia = calcularDia; module.exports.resumenSemana = resumenSemana; module.exports.modeloDia = modeloDia;
