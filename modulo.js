/* Módulo de análisis de jornadas: Resumen, Jornadas, Semana, Ajustes, Descargar, Reglas y Bitácora.
   Lo usan el panel de empresa (/panel) y la consola de Advantage (/consola). Los números los calcula el servidor. */
(function () {
  'use strict';
  const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'], DS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const esc = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hhmm = m => m == null ? '—' : String(((Math.floor(m / 60) % 24) + 24) % 24).padStart(2, '0') + ':' + String(((m % 60) + 60) % 60).padStart(2, '0');
  const dur = m => { if (m == null) return '—'; const h = Math.floor(Math.abs(m) / 60), x = Math.abs(m) % 60; return h ? (x ? h + ' h ' + x + ' min' : h + ' h') : x + ' min'; };
  const suma = (f, n) => { const [y, m, d] = f.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
  const dsem = f => { const [y, m, d] = f.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
  const lunes = f => suma(f, -((dsem(f) + 6) % 7));
  const corta = f => { const [, m, d] = f.split('-').map(Number); return DS[dsem(f)] + ' ' + d + ' ' + MES[m - 1]; };
  const larga = f => { const [y, m, d] = f.split('-').map(Number); return DS[dsem(f)] + ' ' + d + ' ' + MES[m - 1] + ' ' + y; };
  const hoyLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  const CAMPOS = { ent: 'entrada', sc: 'salida a comida', rc: 'regreso de comida', sal: 'salida', inc: 'incidencia' };
  const chip = i => '<span class="m-chip ' + i.k + '" title="' + esc(i.l || '') + '">' + esc(i.t) + '</span>';
  const chipsDe = x => x.inc.length ? x.inc.map(chip).join(' ') : '<span class="m-chip ok">Sin incidencias</span>';
  const NOMBRE_T = { ENTRADA: 'Entrada', SALIDA_COMIDA: 'Salida a comida', REGRESO_COMIDA: 'Regreso de comida', SALIDA: 'Salida' };
  const CAMPO_T = { ENTRADA: 'ent', SALIDA_COMIDA: 'sc', REGRESO_COMIDA: 'rc', SALIDA: 'sal' };
  const etiquetar = l => { const tot = {}, vis = {}; l.forEach(x => { tot[x.t] = (tot[x.t] || 0) + 1; }); return l.map(x => { vis[x.t] = (vis[x.t] || 0) + 1; return Object.assign({}, x, { txt: (tot[x.t] > 1 ? vis[x.t] + '.ª ' : '') + NOMBRE_T[x.t] }); }); };
  const SEMANALES = ['resumen', 'jornadas', 'semana', 'ajustes', 'descarga'];

  function montar(op) {
    const raiz = op.raiz, base = op.base;
    const ST = { tab: 'resumen', fecha: hoyLocal(), week: false, emp: 'all', solo: false, q: '', useAdj: false, sel: null, dPer: 'semana', dEmp: 'all', dDes: '', dHas: '', cache: {}, pend: 0, pre: null };
    let vivo = true;
    const extras = op.extras || [];
    const tabs = [['resumen', 'Resumen del día'], ['jornadas', 'Jornadas'], ['semana', 'Semana y límites'], ['ajustes', 'Ajustes']].concat(extras.map(e => [e.id, e.titulo]), [['descarga', 'Descargar'], ['reglas', 'Reglas'], ['bitacora', 'Bitácora']]);
    raiz.innerHTML = '<div class="mod"><div class="m-bar"><div class="m-wrap"><div class="m-tabs" role="tablist">' +
      tabs.map(t => '<button class="m-tab" role="tab" data-t="' + t[0] + '" aria-selected="false">' + esc(t[1]) + '<span class="m-n" hidden></span></button>').join('') +
      '</div><div class="m-days" id="m-days"></div></div></div><div class="m-wrap m-main">' +
      tabs.map(t => '<section class="m-panel" data-p="' + t[0] + '"></section>').join('') + '</div><div class="m-toast" hidden></div></div>';
    const $ = s => raiz.querySelector(s), $$ = s => raiz.querySelectorAll(s), panel = t => raiz.querySelector('[data-p="' + t + '"]');
    extras.forEach(e => { panel(e.id).appendChild(e.el); });
    const toast = m => { if (op.toast) return op.toast(m); const t = $('.m-toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, 4000); };
    const get = async ruta => { const r = await op.api('GET', base + ruta); if (!r || !r.ok) { toast((r && r.mensaje) || 'No se pudo cargar.'); return null; } return r; };
    const carga = t => { panel(t).innerHTML = '<div class="m-card"><p class="m-vacio">Cargando…</p></div>'; };

    /* ---------- Datos de la semana ---------- */
    async function datos() {
      const lu = lunes(ST.fecha), k = lu + '|' + (ST.useAdj ? 1 : 0);
      if (!ST.cache[k]) { const r = await get('/jornadas?desde=' + lu + '&hasta=' + suma(lu, 6) + '&ajustes=' + (ST.useAdj ? 1 : 0)); if (!r) return null; ST.cache[k] = r; }
      return ST.cache[k];
    }
    function olvidar() { ST.cache = {}; }
    async function contarPendientes() {
      const r = await op.api('GET', base + '/ajustes'); if (!r || !r.ok) return;
      ST.pend = r.ajustes.filter(a => a.estado === 'pendiente').length;
      const n = $('[data-t="ajustes"] .m-n'); if (n) { n.textContent = ST.pend; n.hidden = !ST.pend; }
    }

    /* ---------- Selector de día ---------- */
    function pintarDias() {
      const lu = lunes(ST.fecha), hoy = hoyLocal(); let h = '<button class="m-nav" data-sem="-1" title="Semana anterior" aria-label="Semana anterior">‹</button>';
      for (let i = 0; i < 7; i++) { const f = suma(lu, i), p = corta(f).split(' '); h += '<button class="m-day' + (f === hoy ? ' hoy' : '') + '" data-f="' + f + '" aria-pressed="' + (f === ST.fecha) + '">' + p[0] + '<small>' + p[1] + ' ' + p[2] + '</small></button>'; }
      h += '<button class="m-nav" data-sem="1" title="Semana siguiente" aria-label="Semana siguiente">›</button><button class="m-btn sm" data-hoy="1">Hoy</button>';
      $('#m-days').innerHTML = h;
    }

    /* ---------- Resumen del día ---------- */
    async function rResumen() {
      const D = await datos(); if (!D) return;
      const rs = D.jornadas.filter(x => x.fecha === ST.fecha), personas = D.personas, hoy = hoyLocal();
      const pres = rs.filter(x => !x.falta).length, tot = personas.filter(p => String(p.estatus).toLowerCase() === 'activo').length || personas.length;
      const hay = rs.filter(x => x.efectivo != null), prom = hay.length ? hay.reduce((s, x) => s + x.efectivo, 0) / hay.length : 0;
      const tarde = rs.filter(x => x.tarde).length, exc = rs.filter(x => x.excComida), excMin = exc.reduce((s, x) => s + x.excComida, 0);
      const ex = rs.reduce((s, x) => s + (x.extra || 0), 0), leg = rs.reduce((s, x) => s + x.inc.filter(i => i.l === 'Ley').length, 0);
      const jd = rs.length ? rs[0].jd : 480, cfg = D.reglas;
      const kp = (c, a, b, s) => '<div class="m-kpi ' + c + '"><small>' + a + '</small><strong>' + b + '</strong><em>' + s + '</em></div>';
      const lista = []; rs.forEach(x => x.inc.filter(i => i.k === 'bad' || i.k === 'warn').forEach(i => lista.push({ x, i }))); lista.sort((a, b) => (b.i.k === 'bad') - (a.i.k === 'bad'));
      const filas = personas.map(p => {
        const x = rs.find(r => r.num === p.num), nm = esc(p.nombre.split(' ').slice(0, 2).join(' '));
        if (!x) return '<div class="m-brow"><span class="m-nm" title="' + esc(p.puesto) + '">' + nm + '</span><span style="color:var(--muted)">Sin jornada este día</span><span></span></div>';
        if (x.falta) return '<div class="m-brow"><span class="m-nm">' + nm + '</span><span>' + chip(x.inc[0]) + '</span><span></span></div>';
        const sc = 100 / 13, ef = x.efectivo;
        const o = ef == null ? '<div class="m-seg" style="left:0;width:100%;background:repeating-linear-gradient(45deg,#d9e3ec,#d9e3ec 5px,#eef3f7 5px,#eef3f7 10px)"></div>' :
          '<div class="m-seg" style="left:0;width:' + Math.min(x.ord, 13 * 60) * sc / 60 + '%;background:#0079c0"></div><div class="m-seg" style="left:' + x.ord * sc / 60 + '%;width:' + x.extra * sc / 60 + '%;background:#e0894a"></div>';
        return '<div class="m-brow"><span class="m-nm" title="' + esc(p.puesto) + '">' + nm + '</span><div class="m-track">' + o + '<i class="m-mark" style="left:' + x.jd * sc / 60 + '%"></i></div><span style="text-align:right">' + (x.en_curso ? 'en curso' : ef == null ? 'sin salida' : dur(ef)) + '</span></div>';
      }).join('');
      panel('resumen').innerHTML =
        (ST.fecha > hoy ? '<div class="m-leg">Este día todavía no llega.</div>' : '') +
        '<div class="m-grid m-kpis">' +
        kp('g', 'Presentes', pres + ' de ' + tot, tot - pres > 0 ? (tot - pres) + ' sin registro' : 'Asistencia completa') +
        kp('', 'Tiempo efectivo promedio', dur(Math.round(prom)), 'Jornada ordinaria: ' + dur(jd)) +
        kp(tarde ? 'w' : '', 'Retardos', tarde, 'Tolerancia ' + cfg.tol + ' min') +
        kp(exc.length ? 'w' : '', 'Comida excedida', exc.length + (exc.length === 1 ? ' persona' : ' personas'), '+' + excMin + ' min sobre ' + cfg.cMax + ' min') +
        kp(ex ? 'w' : '', 'Horas extra del día', dur(ex), 'Detectadas sobre ' + dur(jd)) +
        kp(leg ? 'b' : '', 'Alertas de ley', leg, leg ? 'Requieren revisión' : 'Sin alertas') + '</div>' +
        '<div class="m-grid m-two"><div class="m-card"><h2>Tiempo efectivo · ' + corta(ST.fecha) + '</h2><p class="m-sub">Salida menos entrada menos comida. La línea marca la jornada ordinaria de ' + dur(jd) + '.</p>' +
        '<div class="m-legend"><span><i style="background:#0079c0"></i>Ordinarias</span><span><i style="background:#e0894a"></i>Extra</span><span><i style="background:repeating-linear-gradient(45deg,#d9e3ec,#d9e3ec 3px,#eef3f7 3px,#eef3f7 6px)"></i>Sin salida o en curso</span></div>' + (filas || '<p class="m-vacio">Todavía no hay personas dadas de alta.</p>') + '</div>' +
        '<div class="m-card"><h2>Requiere atención</h2><p class="m-sub">Rojo es límite de ley o dato faltante. Naranja es política de la empresa.</p>' +
        (lista.length ? lista.map(({ x, i }) => '<div class="m-alert"><span class="m-chip ' + i.k + '">' + (i.l === 'Ley' ? 'Ley' : i.l === 'Registro' ? 'Registro' : i.l === 'Seguridad' ? 'Seguridad' : 'Política') + '</span><div class="t"><b>' + esc(x.nombre) + '</b><span>' + esc(i.t) + '</span></div><button class="m-btn sm" data-ver="' + esc(x.num) + ',' + x.fecha + '" type="button">Ver</button></div>').join('') : '<p class="m-sub">Nada que revisar este día.</p>') + '</div></div>';
    }

    /* ---------- Jornadas ---------- */
    function filtradas(D) {
      return D.jornadas.filter(x => (ST.week || x.fecha === ST.fecha) && (ST.emp === 'all' || x.num === ST.emp) && (!ST.solo || x.inc.some(i => i.k !== 'info')) && (!ST.q || x.nombre.toLowerCase().includes(ST.q.toLowerCase())))
        .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.nombre.localeCompare(b.nombre));
    }
    async function rJornadas(conservar) {
      const D = await datos(); if (!D) return; const f = filtradas(D);
      const opts = '<option value="all">Todo el personal</option>' + D.personas.map(p => '<option value="' + esc(p.num) + '"' + (ST.emp === p.num ? ' selected' : '') + '>' + esc(p.nombre) + '</option>').join('');
      const tbl = f.map(x => {
        const s = ST.sel && ST.sel.num === x.num && ST.sel.fecha === x.fecha;
        return '<tr data-r="' + esc(x.num) + ',' + x.fecha + '"' + (s ? ' class="sel"' : '') + '><td>' + corta(x.fecha) + '</td><td>' + esc(x.nombre) + (x.ajustada ? ' <span class="m-chip info">ajustada</span>' : '') + '</td>' +
          '<td>' + hhmm(x.ent) + '</td><td>' + hhmm(x.sc) + '</td><td>' + hhmm(x.rc) + '</td><td>' + hhmm(x.sal) + '</td><td class="n">' + (x.comida == null ? '—' : x.comida + ' min') + '</td><td class="n"><b>' + (x.efectivo == null ? '—' : dur(x.efectivo)) + '</b></td><td class="n">' + (x.extra ? dur(x.extra) : '—') + '</td><td>' + chipsDe(x) + '</td></tr>';
      }).join('');
      const sel = ST.sel && D.jornadas.find(x => x.num === ST.sel.num && x.fecha === ST.sel.fecha);
      panel('jornadas').innerHTML = '<div class="m-card"><h2>Jornadas registradas</h2><p class="m-sub">Una fila por persona y día. Los registros originales no se editan; los ajustes viven en su propia pestaña.</p>' +
        '<div class="m-tools"><label>Persona<select id="f-emp">' + opts + '</select></label><label>Buscar nombre<input type="text" id="f-q" value="' + esc(ST.q) + '" placeholder="Nombre"></label>' +
        '<label class="ck"><input type="checkbox" id="f-week"' + (ST.week ? ' checked' : '') + '> Toda la semana</label><label class="ck"><input type="checkbox" id="f-solo"' + (ST.solo ? ' checked' : '') + '> Solo con incidencias</label>' +
        '<label class="ck"><input type="checkbox" id="f-adj"' + (ST.useAdj ? ' checked' : '') + '> Aplicar ajustes aprobados</label></div>' +
        '<div class="m-tw"><table><thead><tr><th>Fecha</th><th>Empleado</th><th>Entrada</th><th>A comida</th><th>Regreso</th><th>Salida</th><th class="n">Comida</th><th class="n">T. efectivo</th><th class="n">Extra</th><th>Incidencias</th></tr></thead><tbody>' +
        (tbl || '<tr><td colspan="10">Sin resultados con estos filtros.</td></tr>') + '</tbody></table></div><p class="m-note">' + f.length + ' jornadas. Toca una fila para ver el cálculo.</p></div><div id="m-detalle">' + (sel ? detalle(sel, D) : '') + '</div>';
      if (conservar) { const el = $('#f-q'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
    }
    function detalle(x, D) {
      const head = '<h2>' + esc(x.nombre) + ' · ' + corta(x.fecha) + '</h2>';
      if (x.falta) return '<div class="m-card">' + head + '<p class="m-sub">' + chipsDe(x) + '</p><p><button class="m-btn sm" data-ajustar="' + esc(x.num) + ',' + x.fecha + '">Registrar un ajuste</button></p></div>';
      const lo = Math.min(360, Math.floor((x.ent == null ? 360 : x.ent) / 60) * 60), fin = x.sal != null ? x.sal : x.rc != null ? x.rc : (x.ent || 0) + 60, hi = Math.max(1320, Math.ceil(fin / 60) * 60), w = hi - lo, pc = m => ((m - lo) / w * 100).toFixed(2);
      let seg = ''; const trab = (i, f, c) => f > i ? '<div class="m-seg" style="left:' + pc(i) + '%;width:' + ((f - i) / w * 100).toFixed(2) + '%;background:' + c + '"></div>' : '';
      if (x.ent != null) {
        if (x.sc != null && x.rc != null) { seg += trab(x.ent, x.sc, '#0079c0'); seg += '<div class="m-seg" style="left:' + pc(x.sc) + '%;width:' + ((x.rc - x.sc) / w * 100).toFixed(2) + '%;background:' + (x.dentro ? 'repeating-linear-gradient(45deg,#74d12e,#74d12e 4px,#a8e57d 4px,#a8e57d 8px)' : '#c4cfd9') + '"></div>'; seg += trab(x.rc, x.sal != null ? x.sal : x.rc, '#0079c0'); }
        else seg += trab(x.ent, fin, '#0079c0');
      }
      if (x.extra > 0 && x.sal != null) seg += trab(x.sal - x.extra, x.sal, '#e0894a');
      let tk = ''; for (let h = lo / 60; h <= hi / 60; h += 3) tk += '<span style="left:' + pc(h * 60) + '%">' + hhmm(h * 60) + '</span>';
      let mapa = '';
      if (x.dist != null) {
        const R = x.radio, rs = 40, dd = Math.min(x.dist, R * 1.4) * rs / R, ang = x.ang == null ? 0 : x.ang, px = 60 + dd * Math.cos(ang), py = 60 + dd * Math.sin(ang), fuera = x.dist > R;
        mapa = '<div style="display:flex;gap:14px;align-items:center;margin-top:12px;flex-wrap:wrap"><svg viewBox="0 0 120 120" width="120" height="120" role="img" aria-label="Posición respecto a la sede"><rect width="120" height="120" rx="10" fill="#262b30"/><path d="M0 40H120M0 85H120M35 0V120M80 0V120" stroke="#3d444b" stroke-width="3" fill="none"/><circle cx="60" cy="60" r="' + rs + '" fill="rgba(116,209,46,.10)" stroke="#74d12e" stroke-dasharray="4 3"/><circle cx="60" cy="60" r="3" fill="#74d12e"/><circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="5" fill="' + (fuera ? '#e0894a' : '#4db3f5') + '" stroke="#fff" stroke-width="1.5"/></svg>' +
          '<div class="m-note" style="margin:0">Ubicación al marcar la entrada: a <b>' + x.dist + ' m</b> de la sede (' + (fuera ? 'fuera' : 'dentro') + ' del radio de ' + R + ' m).<br>Coordenadas y hora se guardan automáticamente con cada marca.</div></div>';
      }
      const ajs = x.ajustes.length ? '<p class="m-note">Ajustes de este día: ' + x.ajustes.map(z => CAMPOS[z.campo] + ' (' + z.estado + ')').join(', ') + '.</p>' : '';
      let filas;
      if (x.en_curso) filas = '<dt>Estado</dt><dd>jornada en curso</dd>';
      else if (x.bruto == null) filas = '<dt>Entrada a salida</dt><dd>sin marca de salida</dd>';
      else filas = '<dt>Salida menos entrada (' + hhmm(x.sal) + ' − ' + hhmm(x.ent) + ')</dt><dd>' + dur(x.bruto + (x.interrupciones || 0)) + '</dd>' + (x.interrupciones ? '<dt>Menos tiempo fuera autorizado</dt><dd>− ' + dur(x.interrupciones) + '</dd>' : '') +
        (x.dentro ? '<dt>Comida de ' + (x.comida == null ? '—' : x.comida + ' min') + ' dentro del centro de trabajo</dt><dd>cuenta como efectivo</dd>' : '<dt>Menos comida fuera (' + (x.comida == null ? 'sin marcar' : x.comida + ' min') + ')</dt><dd>− ' + dur(x.comida || 0) + '</dd>') +
        '<dt class="tot">Tiempo efectivo</dt><dd class="tot">' + dur(x.efectivo) + '</dd><dt>Jornada ordinaria (' + x.tipo + ')</dt><dd>' + dur(x.jd) + '</dd><dt>Ordinarias registradas</dt><dd>' + dur(x.ord) + '</dd><dt>Extraordinarias</dt><dd>' + (x.extra ? dur(x.extra) : '0 min') + '</dd>';
      return '<div class="m-card">' + head + '<p class="m-sub">' + esc(x.puesto) + (x.curp ? ' · CURP ' + esc(x.curp) : '') + (x.prog != null ? ' · entrada programada ' + hhmm(x.prog) : '') + '</p>' +
        '<div class="m-grid m-two"><div><div class="m-legend"><span><i style="background:#0079c0"></i>Trabajo</span><span><i style="background:#c4cfd9"></i>Comida fuera</span><span><i style="background:#74d12e"></i>Comida dentro</span><span><i style="background:#e0894a"></i>Extra</span></div>' +
        '<div style="margin:0 22px"><div class="m-tl">' + seg + '</div><div class="m-ticks">' + tk + '</div></div><p style="margin:12px 0 6px">' + chipsDe(x) + '</p>' +
        '<p class="m-note" style="margin:0 0 8px"><b>Marcas del día:</b> ' + etiquetar(x.marcas || []).map(k => esc(k.txt) + ' ' + hhmm(k.min) + (k.aj ? ' <span class="m-chip info">ajustada</span>' : '')).join(' · ') + '</p>' + ajs +
        '<p><button class="m-btn sm" data-ajustar="' + esc(x.num) + ',' + x.fecha + '">Registrar un ajuste</button></p></div><div><dl class="m-calc">' + filas + '</dl></div></div>' + mapa + '</div>';
    }

    /* ---------- Semana y límites ---------- */
    async function rSemana() {
      const r = await get('/semana?fecha=' + ST.fecha + '&ajustes=' + (ST.useAdj ? 1 : 0)); if (!r) return;
      const lim = (r.personas[0] ? r.personas[0].lim : 2760) / 60, max = Math.max(lim + 12, 70);
      const rows = r.personas.map(s => { const pc = h => (h / max * 100).toFixed(1), t = Math.min(s.total, s.lim);
        return '<tr><td>' + esc(s.nombre) + '</td><td class="n">' + s.n + '</td><td class="n"><b>' + dur(s.total) + '</b></td><td style="min-width:200px"><div class="m-track"><div class="m-seg" style="left:0;width:' + pc(t / 60) + '%;background:#0079c0"></div><div class="m-seg" style="left:' + pc(t / 60) + '%;width:' + pc(Math.max(0, s.total - s.lim) / 60) + '%;background:#e0894a"></div><i class="m-mark" style="left:' + pc(lim) + '%"></i></div></td>' +
          '<td class="n">' + dur(s.ord) + '</td><td class="n">' + (s.extra ? dur(s.extra) : '—') + '</td><td class="n">' + (s.dob ? dur(s.dob) : '—') + '</td><td class="n">' + (s.tri ? dur(s.tri) : '—') + '</td><td class="n">' + s.dias + '</td><td style="white-space:normal;min-width:270px">' + (s.al.length ? s.al.map(chip).join(' ') : '<span class="m-chip ok">Dentro de límites</span>') + '</td></tr>'; }).join('');
      const a = r.desde.split('-'), b = r.hasta.split('-');
      panel('semana').innerHTML = '<div class="m-card"><h2>Semana del ' + (+a[2]) + ' de ' + MES[a[1] - 1] + ' al ' + (+b[2]) + ' de ' + MES[b[1] - 1] + '</h2><p class="m-sub">Límite semanal de ' + lim + ' h para ' + r.reglas.anio + '. La línea de cada barra marca ese límite.' + (ST.useAdj ? ' Incluye ajustes aprobados.' : '') + '</p>' +
        '<div class="m-tools"><label class="ck"><input type="checkbox" id="f-adj"' + (ST.useAdj ? ' checked' : '') + '> Aplicar ajustes aprobados</label></div>' +
        '<div class="m-tw"><table><thead><tr><th>Empleado</th><th class="n">Días</th><th class="n">T. efectivo</th><th>Contra el límite</th><th class="n">Ordinarias</th><th class="n">Extra</th><th class="n">Dobles</th><th class="n">Triples</th><th class="n">Días con extra</th><th>Alertas</th></tr></thead><tbody>' + (rows || '<tr><td colspan="10">Todavía no hay personas.</td></tr>') + '</tbody></table></div>' +
        '<p class="m-note">Criterio: extra semanal = lo mayor entre la suma de extras diarias y lo que pasa del límite semanal. Las primeras 9 h extra de la semana se cuentan como dobles y el resto como triples, con tope de 4 h triples. Confirma el criterio con tu abogado laboral antes de usarlo para pagar nómina.</p></div>';
    }

    /* ---------- Ajustes ---------- */
    async function rAjustes() {
      const [r, D] = await Promise.all([get('/ajustes'), datos()]); if (!r || !D) return;
      ST.pend = r.ajustes.filter(a => a.estado === 'pendiente').length; const nb = $('[data-t="ajustes"] .m-n'); nb.textContent = ST.pend; nb.hidden = !ST.pend;
      const rows = r.ajustes.map(a => '<tr><td>' + corta(a.fecha) + '</td><td>' + esc(a.nombre) + '</td><td>' + esc(a.etiqueta) + '</td><td>' + (a.campo === 'inc' ? '—' : a.original != null ? hhmm(a.original) : 'sin marca') + '</td><td><b>' + (a.campo === 'inc' ? esc(a.valor_txt) : hhmm(a.valor_min)) + '</b></td>' +
        '<td style="white-space:normal;min-width:240px">' + esc(a.motivo) + '</td><td>' + esc(String(a.por).replace(/ \((admin|supervisor|advantage)\)$/, '')) + '<br><small style="color:var(--muted)">' + esc(new Date(a.creado).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' })) + '</small></td>' +
        '<td>' + (a.estado === 'aprobado' ? '<span class="m-chip ok">Aprobado</span>' : a.estado === 'rechazado' ? '<span class="m-chip bad">Rechazado</span>' : '<button class="m-btn sm" data-ap="' + a.id + '">Aprobar</button> <button class="m-btn sm" data-re="' + a.id + '">Rechazar</button> <span class="m-chip warn">Pendiente</span>') + '</td></tr>').join('');
      const pre = ST.pre || {}, lu = lunes(ST.fecha), hoy = hoyLocal();
      panel('ajustes').innerHTML = '<div class="m-grid m-two"><div class="m-card"><h2>Ajustes</h2><p class="m-sub">El registro original nunca se cambia. Un ajuste es un registro aparte con motivo, autor y fecha. Activa «Aplicar ajustes aprobados» en Jornadas o Semana para ver los cálculos con ellos.</p>' +
        '<div class="m-tw"><table><thead><tr><th>Día</th><th>Empleado</th><th>Campo</th><th>Original</th><th>Ajustado</th><th>Motivo</th><th>Registró</th><th>Estado</th></tr></thead><tbody>' + (rows || '<tr><td colspan="8">Todavía no hay ajustes.</td></tr>') + '</tbody></table></div></div>' +
        '<div class="m-card"><h2>Nuevo ajuste</h2><p class="m-sub">Se guarda como pendiente hasta que se apruebe.</p><div class="m-stack">' +
        '<label>Empleado<select id="n-e">' + D.personas.map(p => '<option value="' + esc(p.num) + '"' + (pre.num === p.num ? ' selected' : '') + '>' + esc(p.nombre) + '</option>').join('') + '</select></label>' +
        '<label>Día<input type="date" id="n-d" value="' + (pre.fecha || (ST.fecha > hoy ? hoy : ST.fecha)) + '" max="' + hoy + '"></label>' +
        '<label>Marca a corregir<select id="n-c"><option>Cargando…</option></select></label>' +
        '<label id="n-hl">Hora correcta<input type="time" id="n-h" value="17:00"></label><label id="n-tl" hidden>Incidencia<input type="text" id="n-t" placeholder="Permiso con goce autorizado" maxlength="120"></label>' +
        '<label>Motivo (obligatorio)<input type="text" id="n-m" placeholder="Qué pasó y quién lo confirmó" maxlength="300"></label><button class="m-btn pri" id="n-go" type="button">Registrar ajuste</button></div></div></div>';
      ST.pre = null; cargarMarcas();
    }
    // Lista las marcas de esa persona ese día para elegir cuál corregir (o agregar una que faltó)
    async function cargarMarcas() {
      const sel = $('#n-c'); if (!sel) return; const num = $('#n-e').value, f = $('#n-d').value; if (!num || !f) return;
      const r = await op.api('GET', base + '/marcas-dia?num=' + encodeURIComponent(num) + '&fecha=' + f); if (!$('#n-c')) return;
      const marcas = r && r.ok ? r.marcas : [];
      sel.innerHTML = (marcas.length ? '<optgroup label="Corregir la hora de una marca">' + marcas.map(k => '<option value="m:' + esc(k.id) + '">' + esc(k.etiqueta) + ' · ' + hhmm(k.min) + (k.min >= 1440 ? ' (día siguiente)' : '') + '</option>').join('') + '</optgroup>' : '') +
        '<optgroup label="Agregar una marca que faltó">' + ['ENTRADA', 'SALIDA_COMIDA', 'REGRESO_COMIDA', 'SALIDA'].map(t => '<option value="n:' + t + '">' + NOMBRE_T[t] + '</option>').join('') + '</optgroup><optgroup label="Otro"><option value="inc">Incidencia (falta justificada, permiso…)</option></optgroup>';
      if (!marcas.length) sel.value = 'n:ENTRADA';
      const preset = marcas.length ? sel.value : 'n:ENTRADA'; const inc = preset === 'inc'; $('#n-hl').hidden = inc; $('#n-tl').hidden = !inc;
    }

    /* ---------- Descargar ---------- */
    function rangoDescarga() {
      const lu = lunes(ST.fecha);
      if (ST.dPer === 'dia') return [ST.fecha, ST.fecha];
      if (ST.dPer === 'semana') return [lu, suma(lu, 6)];
      if (ST.dPer === 'mes') { const [y, m] = ST.fecha.split('-'); const sig = +m === 12 ? (+y + 1) + '-01-01' : y + '-' + String(+m + 1).padStart(2, '0') + '-01'; return [y + '-' + m + '-01', suma(sig, -1)]; }
      return [ST.dDes || ST.fecha, ST.dHas || ST.dDes || ST.fecha];
    }
    async function rDescarga(D) {
      D = D || await datos(); if (!D) return; const [d, h] = rangoDescarga();
      panel('descarga').innerHTML = '<div class="m-grid m-two"><div class="m-card"><h2>Descargar datos</h2><p class="m-sub">El servidor arma el archivo con los datos de ' + esc(op.alcance || 'tu equipo') + '. Nadie puede pedir los datos de otra empresa.</p>' +
        '<div class="m-tools"><label>Periodo<select id="d-per"><option value="dia"' + (ST.dPer === 'dia' ? ' selected' : '') + '>Solo ' + corta(ST.fecha) + '</option><option value="semana"' + (ST.dPer === 'semana' ? ' selected' : '') + '>Semana del ' + corta(lunes(ST.fecha)) + '</option><option value="mes"' + (ST.dPer === 'mes' ? ' selected' : '') + '>El mes completo</option><option value="rango"' + (ST.dPer === 'rango' ? ' selected' : '') + '>Otro rango…</option></select></label>' +
        (ST.dPer === 'rango' ? '<label>Desde<input type="date" id="d-des" value="' + d + '"></label><label>Hasta<input type="date" id="d-has" value="' + h + '"></label>' : '') +
        '<label>Persona<select id="d-emp"><option value="all">Todo el personal</option>' + D.personas.map(p => '<option value="' + esc(p.num) + '"' + (ST.dEmp === p.num ? ' selected' : '') + '>' + esc(p.nombre) + '</option>').join('') + '</select></label>' +
        '<label class="ck"><input type="checkbox" id="f-adj"' + (ST.useAdj ? ' checked' : '') + '> Aplicar ajustes aprobados</label></div>' +
        '<p style="display:flex;gap:8px;flex-wrap:wrap;margin:0 0 12px"><button class="m-btn pri" id="d-go" type="button">Descargar asistencia (CSV)</button>' +
        (op.descargasExtra || []).map((e, i) => '<button class="m-btn" data-extra="' + i + '" type="button">' + esc(e.texto) + '</button>').join('') + '</p>' +
        '<p class="m-note">Del ' + larga(d) + ' al ' + larga(h) + '. Una fila por persona y día, con los datos mínimos que piden las disposiciones de la STPS: empresa, RFC, nombre, CURP, puesto, fecha, inicio y término, horas ordinarias y extraordinarias, incidencias y descansos. Los ajustes salen en su propia columna. El archivo abre directo en Excel.</p></div>' +
        '<div class="m-card"><h2>Qué trae el archivo</h2><p class="m-sub">Columnas de la descarga de asistencia.</p><p class="m-note" style="margin-top:0">Razón social · RFC · Número · Nombre · CURP · Puesto · Fecha · Hora de inicio · Salida a comida · Regreso de comida · Hora de término · Descanso (min) · Tiempo efectivo (h) · Horas ordinarias · Horas extraordinarias · Incidencias · Distancia a sede (m) · Ajustes (aparte).</p>' +
        '<p class="m-note">Cada descarga queda anotada en la bitácora con la persona y la hora.</p></div></div>';
    }

    /* ---------- Reglas ---------- */
    async function rReglas() {
      const r = await get('/reglas'); if (!r) return; const c = r.reglas, ed = r.editable;
      const R = (t, txt, src, k, inp) => '<tr><td><span class="m-chip ' + k + '">' + (k === 'bad' ? 'Ley' : k === 'info' ? 'Disposición' : k === 'ok' ? 'Verificar' : 'Política') + '</span></td><td><b>' + t + '</b></td><td>' + inp + '</td><td>' + src + '</td><td>' + txt + '</td></tr>';
      const sel = (id, o, v) => ed ? '<select id="' + id + '">' + o.map(([a, b]) => '<option value="' + a + '"' + (String(v) === a ? ' selected' : '') + '>' + b + '</option>').join('') + '</select>' : esc((o.find(x => x[0] === String(v)) || [0, v])[1]);
      const num = (id, v, u) => ed ? '<input type="number" id="' + id + '" value="' + v + '" min="0"> ' + u : '<b>' + v + '</b> ' + u;
      panel('reglas').innerHTML = '<div class="m-card"><h2>Reglas que usa el panel</h2><p class="m-sub">Los topes legales vienen de la LFT reformada (DOF, 1 de mayo de 2026) y de las disposiciones de la STPS del 16 de diciembre de 2026. Las políticas son decisión de cada empresa.' + (ed ? ' Cambia un valor y pulsa «Guardar reglas»: todo se recalcula.' : ' Solo el administrador de la empresa puede cambiarlas.') + '</p>' +
        '<div class="m-leg w"><b>Antes de usarlo en nómina:</b> estas reglas se tomaron de fuentes publicadas, no de una asesoría legal. Valida los criterios con un abogado laboral o con el texto oficial.</div>' +
        '<div class="m-tw"><table class="m-rtab"><thead><tr><th>Tipo</th><th>Regla</th><th>Valor</th><th>Fuente</th><th>Cómo se aplica aquí</th></tr></thead><tbody>' +
        R('Año de vigencia', 'Define el límite semanal de jornada.', 'LFT reformada', 'bad', sel('c-anio', [['2026', '2026 · 48 h'], ['2027', '2027 · 46 h']], c.anio)) +
        R('Tipo de jornada', '8 h diurna, 7 h nocturna, 7.5 h mixta. Lo que pase de ahí en un día cuenta como extra. Cada persona puede tener la suya en su ficha; este valor se usa si no tiene.', 'Art. 61', 'bad', sel('c-tipo', [['diurna', 'Diurna'], ['nocturna', 'Nocturna'], ['mixta', 'Mixta']], c.tipo)) +
        R('Extra por día y por semana', 'Máximo 4 h extra al día y en 4 días por semana. Dobles hasta 9 h por semana en 2026 y 2027; hasta 4 h triples más.', 'Arts. 66 y 68', 'bad', 'fijo') +
        R('Tope diario total', 'Jornada más extra no pasa de 12 h al día.', 'Art. 68', 'bad', 'fijo') +
        R('Comida o descanso mínimo', 'Descanso de al menos 30 min en jornada continua. Confirma el texto vigente del artículo antes de usarlo.', 'Art. 63', 'ok', num('c-cmin', c.cMin, 'min')) +
        R('Comida dentro del centro', 'Si la persona no puede salir durante la comida, ese tiempo cuenta como trabajo efectivo. Se marca en la ficha de cada persona.', 'Art. 64', 'bad', 'Por persona') +
        R('Comida máxima permitida', 'Por encima de este tiempo se marca «comida excedida». Es una regla de la empresa, no de la ley.', 'Política', 'warn', num('c-cmax', c.cMax, 'min')) +
        R('Tolerancia de entrada', 'Minutos de gracia antes de marcar retardo. Se compara con la hora de entrada del turno de cada persona.', 'Política', 'warn', num('c-tol', c.tol, 'min')) +
        R('Radio de la sede', 'Distancia máxima para marcar sin alerta de ubicación. Las sedes con radio propio usan el suyo.', 'Política', 'warn', num('c-rad', c.radio, 'm')) +
        R('Días de descanso', 'Un día de descanso sin marcas no cuenta como falta. Si una persona no tiene descanso capturado, se toma el domingo.', 'Ficha de la persona', 'info', '—') +
        R('Datos del registro', 'Empresa, RFC, nombre, CURP, puesto, fecha, inicio y fin, ordinarias, extra, incidencias y descansos. Fecha y hora automáticas, historial de cambios que no se puede borrar, información disponible para la autoridad.', 'STPS, 16 dic 2026', 'info', '—') +
        '</tbody></table></div>' + (ed ? '<p style="margin:12px 0 0"><button class="m-btn pri" id="c-go" type="button">Guardar reglas</button></p>' : '') + '</div>';
    }

    /* ---------- Bitácora ---------- */
    async function rBitacora() {
      const r = await get('/bitacora'); if (!r) return;
      panel('bitacora').innerHTML = '<div class="m-card"><h2>Bitácora de actividad</h2><p class="m-sub">Accesos, descargas, ajustes, cambios de reglas y de personal quedan registrados con persona y hora. ' + esc(op.bitacoraNota || '') + ' Se muestran las últimas 300.</p><div class="m-tw"><table><thead><tr><th>Cuándo</th><th>Quién</th><th>Qué hizo</th></tr></thead><tbody>' +
        (r.filas.map(l => '<tr><td>' + esc(l.cuando) + '</td><td>' + esc(l.quien) + '</td><td style="white-space:normal">' + esc(l.que) + '</td></tr>').join('') || '<tr><td colspan="3">Todavía no hay actividad.</td></tr>') + '</tbody></table></div></div>';
    }

    const R = { resumen: rResumen, jornadas: rJornadas, semana: rSemana, ajustes: rAjustes, descarga: rDescarga, reglas: rReglas, bitacora: rBitacora };
    async function mostrar(t) {
      ST.tab = t; $$('.m-tab').forEach(b => b.setAttribute('aria-selected', b.dataset.t === t)); $$('.m-panel').forEach(p => p.classList.toggle('on', p.dataset.p === t));
      $('#m-days').style.display = SEMANALES.includes(t) ? '' : 'none'; pintarDias();
      const ex = extras.find(e => e.id === t);
      if (ex) { if (ex.alMostrar) ex.alMostrar(); return; }
      if (!panel(t).innerHTML) carga(t);
      try { await R[t](); } catch (e) { if (e.message !== 'SESION') panel(t).innerHTML = '<div class="m-card"><p class="m-vacio">' + esc(e.message || 'No se pudo cargar.') + '</p></div>'; }
    }
    const refrescar = () => { olvidar(); return mostrar(ST.tab); };

    /* ---------- Eventos ---------- */
    async function ejecuta(btn, f) { const t = btn.textContent; btn.disabled = true; try { await f(); } catch (e) { if (e.message !== 'SESION') toast(e.message || 'Ocurrió un error.'); } finally { btn.disabled = false; btn.textContent = t; } }
    raiz.addEventListener('click', async ev => {
      const t = ev.target.closest('button,tr[data-r]'); if (!t || !raiz.contains(t)) return;
      if (t.classList.contains('m-tab')) return mostrar(t.dataset.t);
      if (t.dataset.f !== undefined && t.classList.contains('m-day')) { ST.fecha = t.dataset.f; return mostrar(ST.tab); }
      if (t.dataset.sem) { ST.fecha = suma(ST.fecha, 7 * Number(t.dataset.sem)); return mostrar(ST.tab); }
      if (t.dataset.hoy) { ST.fecha = hoyLocal(); return mostrar(ST.tab); }
      if (t.dataset.ver || t.dataset.r) { const [n, f] = (t.dataset.ver || t.dataset.r).split(','); ST.sel = { num: n, fecha: f };
        if (t.dataset.ver) { ST.fecha = f; ST.week = false; ST.emp = 'all'; ST.solo = false; ST.q = ''; return mostrar('jornadas'); }
        await rJornadas(); const d = $('#m-detalle'); if (d && d.scrollIntoView) d.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); return; }
      if (t.dataset.ajustar) { const [n, f] = t.dataset.ajustar.split(','); ST.pre = { num: n, fecha: f }; return mostrar('ajustes'); }
      if (t.dataset.ap || t.dataset.re) return ejecuta(t, async () => {
        const r = await op.api('POST', base + '/ajuste/resolver', { id: t.dataset.ap || t.dataset.re, accion: t.dataset.ap ? 'aprobar' : 'rechazar' });
        if (!r.ok) return toast(r.mensaje); toast(t.dataset.ap ? 'Ajuste aprobado.' : 'Ajuste rechazado.'); olvidar(); await rAjustes(); });
      if (t.id === 'n-go') return ejecuta(t, async () => {
        const c = $('#n-c').value, body = { num: $('#n-e').value, fecha: $('#n-d').value, motivo: $('#n-m').value, hora: $('#n-h').value, texto: $('#n-t').value };
        if (c.startsWith('m:')) body.marca_id = c.slice(2); else if (c.startsWith('n:')) body.campo = CAMPO_T[c.slice(2)]; else body.campo = 'inc';
        if (!body.motivo.trim()) { toast('Escribe el motivo del ajuste. Es obligatorio.'); $('#n-m').focus(); return; }
        const r = await op.api('POST', base + '/ajuste', body); if (!r.ok) return toast(r.mensaje); toast('Ajuste registrado como pendiente.'); olvidar(); await rAjustes(); });
      if (t.id === 'd-go') return ejecuta(t, async () => {
        const [d, h] = rangoDescarga(); if (h < d) return toast('La fecha final no puede ser antes de la inicial.');
        if ((Date.parse(h) - Date.parse(d)) / 86400000 > 92) return toast('Pide un máximo de 93 días a la vez.');
        await op.bajar(base + '/asistencia.csv?desde=' + d + '&hasta=' + h + '&ajustes=' + (ST.useAdj ? 1 : 0) + (ST.dEmp !== 'all' ? '&num=' + encodeURIComponent(ST.dEmp) : ''), 'asistencia_' + d + '_a_' + h + '.csv'); toast('Archivo descargado.'); });
      if (t.dataset.extra !== undefined) return ejecuta(t, async () => { const e = op.descargasExtra[Number(t.dataset.extra)], [d, h] = rangoDescarga(); const x = e.f(d, h, ST.dEmp !== 'all' ? ST.dEmp : ''); await op.bajar(x.ruta, x.nombre); toast('Archivo descargado.'); });
      if (t.id === 'c-go') return ejecuta(t, async () => {
        const r = await op.api('POST', base + '/reglas', { anio: $('#c-anio').value, tipo: $('#c-tipo').value, cMin: Number($('#c-cmin').value), cMax: Number($('#c-cmax').value), tol: Number($('#c-tol').value), radio: Number($('#c-rad').value) });
        if (!r.ok) return toast(r.mensaje); toast('Reglas guardadas. Todo se recalculó.'); olvidar(); await rReglas(); });
    });
    raiz.addEventListener('change', ev => {
      const id = ev.target.id, v = ev.target;
      if (id === 'f-emp') { ST.emp = v.value; rJornadas(); } else if (id === 'f-week') { ST.week = v.checked; rJornadas(); } else if (id === 'f-solo') { ST.solo = v.checked; rJornadas(); }
      else if (id === 'f-adj') { ST.useAdj = v.checked; mostrar(ST.tab); }
      else if (id === 'd-per') { ST.dPer = v.value; rDescarga(); } else if (id === 'd-emp') { ST.dEmp = v.value; } else if (id === 'd-des') { ST.dDes = v.value; rDescarga(); } else if (id === 'd-has') { ST.dHas = v.value; rDescarga(); }
      else if (id === 'n-c') { $('#n-hl').hidden = v.value === 'inc'; $('#n-tl').hidden = v.value !== 'inc'; }
      else if (id === 'n-e' || id === 'n-d') cargarMarcas();
    });
    raiz.addEventListener('input', ev => { if (ev.target.id === 'f-q') { ST.q = ev.target.value; rJornadas(true); } });
    // El resumen del día se actualiza solo cada minuto
    setInterval(() => { if (vivo && !document.hidden && ST.tab === 'resumen' && raiz.isConnected && !document.querySelector('#velo:not([hidden])')) { olvidar(); rResumen(); } }, 60000);
    pintarDias(); contarPendientes();
    return { mostrar, refrescar, destruir: () => { vivo = false; }, activa: () => ST.tab, ajustarTop: px => raiz.querySelector('.mod').style.setProperty('--m-top', px + 'px') };
  }
  window.Modulo = { montar };
})();
