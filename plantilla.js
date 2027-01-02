// Lee la plantilla de Excel de alta de empresa y la revisa. No escribe nada en la base.
// Todos los mensajes están en español sencillo, pensados para personal que no sabe de sistemas.
const ExcelJS = require('exceljs');

const ZONAS = ['America/Monterrey', 'America/Mexico_City', 'America/Tijuana', 'America/Hermosillo', 'America/Cancun', 'America/Chihuahua', 'America/Mazatlan', 'America/Merida'];
const CURP_RE = /^[A-Z]{4}\d{6}[HMX][A-Z]{2}[A-Z]{3}[A-Z0-9]\d$/;
const CORREO_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const val = c => {
  let v = c && c.value;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) v = v.result;
    else if (v.richText) v = v.richText.map(x => x.text).join('');
    else if (v.text) v = v.text;
    else if (v.formula) v = '';
  }
  return v === undefined || v === null ? '' : v;
};
const txt = c => String(val(c)).trim();
const hora = c => {
  const v = val(c);
  if (v instanceof Date && !isNaN(v)) return String(v.getUTCHours()).padStart(2, '0') + ':' + String(v.getUTCMinutes()).padStart(2, '0');
  const m = String(v).trim().match(/^(\d{1,2}):(\d{2})/);
  return m ? m[1].padStart(2, '0') + ':' + m[2] : '';
};
const fechaISO = c => {
  const v = val(c);
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  const m = String(v).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
};
const num = c => { const v = val(c); if (v === '') return null; const n = Number(String(v).replace(',', '.')); return isFinite(n) ? n : null; };
const siNo = s => /^s[ií]/i.test(String(s).trim());
const sinAcentos = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const clave = s => sinAcentos(s).trim().toLowerCase();

function curpValida(c) {
  if (!CURP_RE.test(c)) return false;
  const mes = Number(c.slice(6, 8)), dia = Number(c.slice(8, 10));
  return mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31;
}

function hoja(wb, nombre) {
  return wb.worksheets.find(w => clave(w.name) === clave(nombre)) || null;
}

async function leer(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); }
  catch (e) { return { ilegible: true, errores: [{ hoja: 'Archivo', fila: null, mensaje: 'No pude abrir el archivo. Verifica que sea la plantilla de Excel (.xlsx) y que no esté dañada.' }], avisos: [] }; }

  const errores = [], avisos = [];
  const err = (h, f, m) => errores.push({ hoja: h, fila: f, mensaje: m });
  const aviso = (h, f, m) => avisos.push({ hoja: h, fila: f, mensaje: m });

  const hEmp = hoja(wb, 'Empresa'), hSed = hoja(wb, 'Sedes'), hTur = hoja(wb, 'Turnos'), hSup = hoja(wb, 'Supervisores'), hPer = hoja(wb, 'Empleados');
  for (const [h, n] of [[hEmp, 'Empresa'], [hSed, 'Sedes'], [hTur, 'Turnos'], [hSup, 'Supervisores'], [hPer, 'Empleados']]) {
    if (!h) err(n, null, 'Falta la hoja "' + n + '". Usa la plantilla original sin borrar hojas.');
  }
  if (!hEmp || !hPer) return { ilegible: true, errores, avisos };

  /* ---- Empresa ---- */
  const datos = {};
  hEmp.eachRow(row => { const k = clave(txt(row.getCell(1))); if (k) datos[k] = txt(row.getCell(2)); });
  const d = k => datos[clave(k)] || '';
  const empresa = {
    razon_social: d('Razón social'),
    nombre_comercial: d('Nombre comercial'),
    zona_horaria: d('Zona horaria'),
    medir_distancia: siNo(d('¿Medir distancia a la sede?')),
    aviso_texto: d('Aviso de privacidad'),
    ficha: {
      rfc: d('RFC'), registro_patronal: d('Registro patronal (IMSS)'), color: d('Color principal'),
      tolerancia_entrada_min: d('Tolerancia de entrada (min)'), comida_max_min: d('Comida máxima permitida (min)'),
      entrega_reportes: d('Entrega de reportes'), correos_reportes: d('Correos que reciben los reportes'),
      responsable: d('Responsable: nombre'), responsable_correo: d('Responsable: correo'), responsable_tel: d('Responsable: teléfono')
    }
  };
  if (!empresa.razon_social && !empresa.nombre_comercial) err('Empresa', null, 'Falta la razón social o el nombre comercial de la empresa.');
  if (!empresa.zona_horaria) err('Empresa', null, 'Falta elegir la zona horaria de la empresa.');
  else if (!ZONAS.includes(empresa.zona_horaria)) err('Empresa', null, 'La zona horaria "' + empresa.zona_horaria + '" no está en la lista. Elígela de la lista desplegable.');
  if (!empresa.aviso_texto) aviso('Empresa', null, 'Falta el aviso de privacidad. Se pondrá un texto provisional; cámbialo antes de usar la empresa de verdad.');

  /* ---- Sedes ---- */
  const sedes = [];
  if (hSed) {
    for (let i = 5; i <= hSed.rowCount; i++) {
      const f = hSed.getRow(i), nombre = txt(f.getCell(1));
      if (!nombre) continue;
      if (clave(nombre) === 'matriz monterrey' && /fila de ejemplo/i.test(txt(f.getCell(6)))) continue; // la fila de ejemplo de la plantilla
      if (sedes.some(s => clave(s.nombre) === clave(nombre))) { err('Sedes', i, 'La sede "' + nombre + '" está repetida.'); continue; }
      const lat = num(f.getCell(3)), lng = num(f.getCell(4));
      if ((lat !== null && Math.abs(lat) > 90) || (lng !== null && Math.abs(lng) > 180)) err('Sedes', i, 'La latitud o la longitud de "' + nombre + '" no es válida.');
      sedes.push({ fila: i, nombre, direccion: txt(f.getCell(2)), lat, lng, radio_m: num(f.getCell(5)), notas: txt(f.getCell(6)) });
    }
  }
  if (empresa.medir_distancia) {
    sedes.filter(s => s.lat === null || s.lng === null).forEach(s => err('Sedes', s.fila, 'La empresa mide la distancia a la sede, pero a "' + s.nombre + '" le falta la latitud o la longitud.'));
    if (!sedes.length) err('Sedes', null, 'La empresa mide la distancia a la sede, pero no hay ninguna sede con ubicación.');
  }

  /* ---- Turnos ---- */
  const turnos = [];
  if (hTur) {
    for (let i = 5; i <= hTur.rowCount; i++) {
      const f = hTur.getRow(i), nombre = txt(f.getCell(1));
      if (!nombre) continue;
      if (nombre === 'Matutino 08:00-17:00' && /fila de ejemplo/i.test(txt(f.getCell(8)))) continue;
      if (turnos.some(t => clave(t.nombre) === clave(nombre))) { err('Turnos', i, 'El turno "' + nombre + '" está repetido.'); continue; }
      turnos.push({ fila: i, nombre, tipo_jornada: txt(f.getCell(2)), entrada: hora(f.getCell(3)), salida: hora(f.getCell(4)), comida_min: num(f.getCell(5)), comida_modo: txt(f.getCell(6)), descanso: txt(f.getCell(7)), notas: txt(f.getCell(8)) });
    }
  }

  /* ---- Supervisores y administradores ---- */
  const supervisores = [];
  if (hSup) {
    for (let i = 5; i <= hSup.rowCount; i++) {
      const f = hSup.getRow(i), correo = txt(f.getCell(2)).toLowerCase(), nombre = txt(f.getCell(1));
      if (!correo && !nombre) continue;
      if (correo === 'monica.reyes@empresa.mx' && /fila de ejemplo/i.test(txt(f.getCell(5)))) continue;
      const nivelTxt = clave(txt(f.getCell(6)));
      const o = { fila: i, nombre, correo, sedes: txt(f.getCell(3)), puede_aprobar: siNo(txt(f.getCell(4))), nivel: nivelTxt.startsWith('admin') ? 'admin' : 'supervisor', num: txt(f.getCell(7)) || null, ok: true };
      let m = null;
      if (!nombre) m = 'Falta el nombre.';
      else if (!correo) m = 'Falta el correo de "' + nombre + '".';
      else if (!CORREO_RE.test(correo)) m = 'El correo "' + correo + '" no parece válido.';
      else if (supervisores.some(s => s.correo === correo)) m = 'El correo "' + correo + '" está repetido.';
      else if (!nivelTxt) m = 'Falta el nivel de "' + nombre + '" (Administrador o Supervisor de equipo).';
      else if (!nivelTxt.startsWith('admin') && !nivelTxt.startsWith('supervisor')) m = 'El nivel "' + txt(f.getCell(6)) + '" no es válido. Usa Administrador o Supervisor de equipo.';
      if (m) { o.ok = false; err('Supervisores', i, m); }
      supervisores.push(o);
    }
  }
  const admins = supervisores.filter(s => s.ok && s.nivel === 'admin');
  if (!admins.length) err('Supervisores', null, 'Debe haber al menos una persona con nivel Administrador en la hoja Supervisores.');
  else if (admins.length === 1) aviso('Supervisores', null, 'Solo hay un administrador. Se recomienda poner al menos dos, para que la empresa no se quede sin acceso si uno se va.');

  /* ---- Empleados ---- */
  const empleados = [];
  const vistosNum = new Map(), vistosCurp = new Map();
  const correosSup = new Set(supervisores.filter(s => s.ok).map(s => s.correo));
  for (let i = 5; i <= hPer.rowCount; i++) {
    const f = hPer.getRow(i), c = n => txt(f.getCell(n));
    const n = c(1), nombre = c(2), apellidos = c(3), curp = c(4).toUpperCase().replace(/\s+/g, '');
    if (![1, 2, 3, 4, 5].some(k => c(k))) continue;
    if (n === '1001' && curp === 'RACA900214MNLMNN08' && c(15) === 'Ejemplo') continue; // la fila de ejemplo de la plantilla
    const o = { fila: i, num: n, nombre, apellidos, curp, puesto: c(5), sede: c(6), turno: c(7), tipo_jornada: c(8), comida: c(9), descanso: c(10), fecha_ingreso: fechaISO(f.getCell(11)), supervisor: c(12).toLowerCase(), contacto: c(13), estatus: clave(c(14)) || 'activo', ok: true };
    const problemas = [];
    if (!n) problemas.push('Falta el número de empleado.');
    else if (vistosNum.has(n)) problemas.push('El número ' + n + ' ya aparece en la fila ' + vistosNum.get(n) + '.');
    if (!nombre) problemas.push('Falta el nombre.');
    if (!apellidos) problemas.push('Faltan los apellidos.');
    if (!curp) problemas.push('Falta la CURP.');
    else if (!curpValida(curp)) problemas.push('La CURP "' + curp + '" no tiene un formato válido (debe tener 18 caracteres).');
    else if (vistosCurp.has(curp)) problemas.push('Esta CURP ya aparece en la fila ' + vistosCurp.get(curp) + '.');
    for (const [k, etq] of [['puesto', 'el puesto'], ['sede', 'la sede'], ['turno', 'el turno'], ['tipo_jornada', 'el tipo de jornada'], ['comida', 'si la comida es dentro o fuera'], ['descanso', 'los días de descanso']]) if (!o[k]) problemas.push('Falta ' + etq + '.');
    if (!['activo', 'baja'].includes(o.estatus)) problemas.push('El estatus debe ser Activo o Baja.');
    if (n && !vistosNum.has(n)) vistosNum.set(n, i);
    if (curp && curpValida(curp) && !vistosCurp.has(curp)) vistosCurp.set(curp, i);
    if (problemas.length) { o.ok = false; problemas.forEach(m => err('Empleados', i, (n ? 'Empleado ' + n + ': ' : '') + m)); }
    else {
      if (o.sede && sedes.length && !sedes.some(s => clave(s.nombre) === clave(o.sede))) aviso('Empleados', i, 'Empleado ' + n + ': la sede "' + o.sede + '" no está en la hoja Sedes.');
      if (o.turno && turnos.length && !turnos.some(t => clave(t.nombre) === clave(o.turno))) aviso('Empleados', i, 'Empleado ' + n + ': el turno "' + o.turno + '" no está en la hoja Turnos.');
      if (o.supervisor && !correosSup.has(o.supervisor)) aviso('Empleados', i, 'Empleado ' + n + ': el supervisor "' + o.supervisor + '" no está en la hoja Supervisores.');
      if (!o.supervisor) aviso('Empleados', i, 'Empleado ' + n + ' no tiene supervisor asignado; solo los administradores podrán verlo.');
    }
    empleados.push(o);
  }
  if (!empleados.length) err('Empleados', null, 'No encontré empleados. Llénalos a partir de la fila 6 de la hoja Empleados.');

  return { ilegible: false, empresa, sedes, turnos, supervisores, empleados, errores, avisos };
}

// Sugiere un código corto para la empresa (por ejemplo "DIST1") a partir de su nombre
function sugerirCodigo(nombre, existentes) {
  const limpio = sinAcentos(nombre).toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(p => p && !['DE', 'LA', 'EL', 'LOS', 'LAS', 'Y', 'SA', 'CV', 'RL', 'S', 'A', 'C', 'V'].includes(p));
  let base = (limpio.join('').slice(0, 4) || 'EMP').padEnd(3, 'X');
  for (let i = 1; i < 100; i++) { const c = base + i; if (!existentes.has(c)) return c; }
  return base + Date.now().toString().slice(-4);
}

module.exports = { leer, sugerirCodigo, curpValida, clave, ZONAS };
