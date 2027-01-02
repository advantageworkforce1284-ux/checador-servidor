// Reglas puras (sin base de datos). Mismas reglas que el servicio de Google.
const SIG = {
  ENTRADA: ['SALIDA_COMIDA', 'SALIDA'],
  SALIDA_COMIDA: ['REGRESO_COMIDA'],
  REGRESO_COMIDA: ['SALIDA'],
  SALIDA: ['ENTRADA']
};
const TIPOS = ['ENTRADA', 'SALIDA_COMIDA', 'REGRESO_COMIDA', 'SALIDA'];

function permitidas(ultima, ahoraMs, maxMs) {
  if (!ultima || ultima.tipo === 'SALIDA') return ['ENTRADA'];
  if (ahoraMs - ultima.ms > maxMs) return ['ENTRADA']; // jornada anterior olvidada
  return SIG[ultima.tipo] || ['ENTRADA'];
}

function decidir(ultima, tipo, ahoraMs, minGapMs, maxMs) {
  const p = permitidas(ultima, ahoraMs, maxMs);
  if (!p.includes(tipo)) return { ok: false, codigo: 'SECUENCIA', permitidas: p };
  if (ultima && ahoraMs - ultima.ms < minGapMs) return { ok: false, codigo: 'MUY_PRONTO', permitidas: p };
  const abierta = !!(ultima && ultima.tipo !== 'SALIDA' && tipo === 'ENTRADA');
  return { ok: true, permitidas: p, jornadaAnteriorAbierta: abierta };
}

function distanciaM(lat1, lng1, lat2, lng2) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

const MENSAJES = {
  CREDENCIALES: 'Número de empleado o PIN incorrecto.',
  BLOQUEADO: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.',
  INACTIVO: 'Tu usuario no está activo. Habla con tu supervisor.',
  AVISO_PENDIENTE: 'Primero debes aceptar el aviso de privacidad.',
  UBICACION: 'Se necesita tu ubicación para registrar la marca.',
  PRECISION: 'Tu ubicación no es lo bastante precisa. Sal a un lugar abierto y vuelve a intentar.',
  SECUENCIA: 'Esa marca no corresponde ahora.',
  MUY_PRONTO: 'Ya registraste una marca hace un momento. Espera un poco.',
  REINGRESO: 'Tu jornada de hoy ya terminó. Para registrar otra entrada necesitas la autorización de tu supervisor.',
  TIPO: 'Tipo de marca no válido.',
  EMPRESA: 'Empresa no reconocida.',
  ERROR: 'Ocurrió un error. Intenta de nuevo.'
};

function nombreTipo(t) {
  return { ENTRADA: 'tu entrada', SALIDA_COMIDA: 'tu salida a comida', REGRESO_COMIDA: 'tu regreso de comida', SALIDA: 'tu salida' }[t] || t;
}

module.exports = { SIG, TIPOS, permitidas, decidir, distanciaM, MENSAJES, nombreTipo };
