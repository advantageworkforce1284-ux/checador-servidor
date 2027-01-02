const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { createApp } = require('./app');

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('Falta DATABASE_URL');
  if (!process.env.PIN_PEPPER) console.warn('AVISO: falta PIN_PEPPER; define una clave secreta larga en las variables de entorno');
  if (!process.env.ADMIN_TOKEN) console.warn('AVISO: falta ADMIN_TOKEN; la administración está desactivada');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10, ssl: process.env.DATABASE_SSL === 'off' || /localhost|127\.0\.0\.1|\/tmp/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false } });
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  const app = createApp({ pool, adminToken: process.env.ADMIN_TOKEN, allowedOrigin: process.env.ALLOWED_ORIGIN, defaultEmpresa: process.env.DEFAULT_EMPRESA, paginaUrl: process.env.PAGINA_URL });
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log('Checador escuchando en el puerto ' + port));
}
main().catch(e => { console.error(e); process.exit(1); });
