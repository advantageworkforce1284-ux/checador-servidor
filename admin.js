#!/usr/bin/env node
// Herramienta de administración. Se usa desde tu computadora:
//   set CHECADOR_URL=https://TU-SERVICIO.onrender.com
//   set ADMIN_TOKEN=tu-clave-de-administrador
//   node scripts/admin.js <comando> ...
const fs = require('fs');
const ExcelJS = require('exceljs');

const URL_BASE = (process.env.CHECADOR_URL || '').replace(/\/$/, '');
const TOKEN = process.env.ADMIN_TOKEN || '';

async function llamar(ruta, cuerpo, metodo = 'POST') {
  if (!URL_BASE || !TOKEN) { console.error('Define CHECADOR_URL y ADMIN_TOKEN (ver LEEME).'); process.exit(1); }
  const r = await fetch(URL_BASE + '/admin' + ruta, { method: metodo, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN }, body: metodo === 'GET' ? undefined : JSON.stringify(cuerpo || {}) });
  const t = await r.text();
  try { return { status: r.status, body: JSON.parse(t) }; } catch (e) { return { status: r.status, body: t }; }
}
const val = c => { let v = c && c.value; if (v && typeof v === 'object' && 'result' in v) v = v.result; if (v && typeof v === 'object' && v.richText) v = v.richText.map(x => x.text).join(''); return v === undefined || v === null ? '' : v; };
const fechaISO = v => (v instanceof Date && !isNaN(v)) ? v.toISOString().slice(0, 10) : (String(v || '').match(/^\d{4}-\d{2}-\d{2}/) || [null])[0];

const ayuda = `Comandos:
  empresa ID "Razón social" [zona_horaria]      Crea o actualiza una empresa
  empresa-excel ID archivo.xlsx                 Crea la empresa con los datos de la hoja Empresa de la plantilla
  ajustes ID clave=valor [clave=valor ...]      Cambia ajustes (medir_distancia=true, permitir_reingreso=false, retencion_meses=13, min_entre_marcas_seg=120, aviso_texto="...", aviso_version=2027-02 ...)
  cargar ID archivo.xlsx [salida-pines.csv]     Carga los empleados de la plantilla y guarda los PIN nuevos en un archivo
  pin ID numero [PIN]                           Restablece el PIN de una persona (sin PIN genera uno)
  marcas ID AAAA-MM archivo.csv                 Descarga las marcas de un mes
  cierre ID AAAA-MM archivo.csv                 Genera el cierre del mes (archivo + huella)
  acuse ID AAAA-MM                              Registra que el cierre se entregó y está respaldado
  purgar ID AAAA-MM                             Limpia ese mes de la base (solo con acuse y plazo cumplido)`;

(async () => {
  const [cmd, id, a, b, ...resto] = process.argv.slice(2);
  if (!cmd) { console.log(ayuda); return; }

  if (cmd === 'empresa') {
    const r = await llamar('/empresa', { id, razon_social: a, ...(b ? { zona_horaria: b } : {}) });
    console.log(r.status, JSON.stringify(r.body)); return;
  }
  if (cmd === 'ajustes') {
    const o = { id };
    for (const kv of [a, b, ...resto].filter(Boolean)) {
      const i = kv.indexOf('='); let k = kv.slice(0, i), v = kv.slice(i + 1);
      if (v === 'true') v = true; else if (v === 'false') v = false; else if (v !== '' && !isNaN(Number(v)) && !/^(aviso_version|aviso_texto)$/.test(k)) v = Number(v);
      o[k] = v;
    }
    const r = await llamar('/empresa', o); console.log(r.status, JSON.stringify(r.body)); return;
  }
  if (cmd === 'empresa-excel') {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(a);
    const ws = wb.getWorksheet('Empresa'); let razon = '', comercial = '';
    ws.eachRow(row => { const k = String(val(row.getCell(1))).trim(); if (k === 'Razón social') razon = String(val(row.getCell(2))).trim(); if (k === 'Nombre comercial') comercial = String(val(row.getCell(2))).trim(); });
    if (!razon && !comercial) { console.error('No encontré la razón social en la hoja Empresa.'); process.exit(1); }
    const r = await llamar('/empresa', { id, razon_social: comercial || razon });
    console.log(r.status, JSON.stringify(r.body), '→', comercial || razon); return;
  }
  if (cmd === 'cargar') {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(a);
    const ws = wb.getWorksheet('Empleados'); const lista = [], omitidas = [];
    for (let i = 6; i <= ws.rowCount; i++) {
      const f = ws.getRow(i), c = n => val(f.getCell(n));
      const num = String(c(1)).trim(); if (!num && !String(c(2)).trim()) continue;
      const rev = String(c(15)).trim();
      if (rev && rev !== 'OK') { omitidas.push(`fila ${i} (${num || 'sin número'}): ${rev}`); continue; }
      lista.push({ num, nombre: String(c(2)).trim(), apellidos: String(c(3)).trim(), curp: String(c(4)).trim().toUpperCase(), puesto: String(c(5)).trim(), sede: String(c(6)).trim(), turno: String(c(7)).trim(), tipo_jornada: String(c(8)).trim(), comida: String(c(9)).trim(), descanso: String(c(10)).trim(), fecha_ingreso: fechaISO(c(11)), supervisor: String(c(12)).trim(), contacto: String(c(13)).trim(), estatus: String(c(14)).trim().toLowerCase() || 'activo' });
    }
    omitidas.forEach(x => console.log('Omitida:', x));
    const r = await llamar('/empleados', { empresa: id, empleados: lista });
    if (r.status !== 200) { console.log(r.status, JSON.stringify(r.body)); process.exit(1); }
    console.log(`Cargadas ${lista.length} personas; PIN nuevos: ${r.body.pins_nuevos.length}; omitidas por errores: ${omitidas.length}`);
    if (r.body.pins_nuevos.length) {
      const salida = b || `pines-${id}.csv`;
      fs.writeFileSync(salida, 'usuario,nombre,pin\n' + r.body.pins_nuevos.map(p => [p.num, '"' + p.nombre.replace(/"/g, '""') + '"', p.pin].join(',')).join('\n') + '\n');
      console.log(`PIN guardados en ${salida}. Entrégalos y luego BORRA ese archivo: no se pueden volver a ver.`);
    }
    return;
  }
  if (cmd === 'pin') { const r = await llamar('/pin', { empresa: id, num: a, pin: b }); console.log(r.status, r.body.ok ? `PIN de ${a}: ${r.body.pin}  (entrégalo a la persona; no se vuelve a mostrar)` : JSON.stringify(r.body)); return; }
  if (cmd === 'marcas') { const r = await llamar(`/marcas.csv?empresa=${encodeURIComponent(id)}&periodo=${a}`, null, 'GET'); fs.writeFileSync(b, r.body); console.log('Guardado en', b); return; }
  if (cmd === 'cierre') {
    const r = await llamar('/cierre', { empresa: id, periodo: a });
    if (r.status !== 200) { console.log(r.status, JSON.stringify(r.body)); process.exit(1); }
    fs.writeFileSync(b, r.body.csv);
    console.log(`Cierre ${a}: ${r.body.filas} marcas\nHuella: ${r.body.huella}\nArchivo: ${b}\nGuárdalo en dos lugares y entrégalo a la empresa; luego registra el acuse.`); return;
  }
  if (cmd === 'acuse') { const r = await llamar('/cierre/acuse', { empresa: id, periodo: a }); console.log(r.status, JSON.stringify(r.body)); return; }
  if (cmd === 'purgar') { const r = await llamar('/purgar', { empresa: id, periodo: a }); console.log(r.status, JSON.stringify(r.body)); return; }
  console.log(ayuda);
})().catch(e => { console.error(e.message || e); process.exit(1); });
