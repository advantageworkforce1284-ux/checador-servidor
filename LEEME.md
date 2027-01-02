# Advantage Checador digital · servidor

Servidor propio para el registro de asistencia. Reemplaza al servicio de Google (Apps Script) cuando la velocidad y el número de usuarios lo piden.

- **Qué hace:** valida número de empleado y PIN, exige ubicación, pone la hora del servidor, impone la secuencia Entrada → (Salida a comida → Regreso) → Salida, impide duplicados y marcas simultáneas, y guarda todo en una base de datos Postgres. Cada empresa es independiente.
- **Qué no hace todavía:** panel real del supervisor, envío automático de reportes por correo, foto con sello, que cada persona cambie su propio PIN, ni el espejo en hojas de Google. Ver el final.

## 1. Crear el servicio en Render

1. **Base de datos.** En Render: *New → PostgreSQL*. Nombre `checador-db`. Región: la más cercana a México que ofrezca tu cuenta (Ohio o Virginia). Plan: el que decidiste (con 5,000 usuarios, el de 1 GB de RAM). Copia la **Internal Database URL**.
2. **Repositorio.** En GitHub crea un repositorio **nuevo** (privado está bien), por ejemplo `checador-servidor`, y sube los archivos de esta carpeta, todos sueltos en el mismo nivel y sin carpetas (sin `node_modules`).
3. **Servicio web.** En Render: *New → Web Service* y elige ese repositorio.
   - Runtime: **Node**
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Health Check Path: `/salud`
   - Plan: Starter para el piloto; Standard para producción.
4. **Variables de entorno** (pestaña *Environment* del servicio):

   | Variable | Qué poner |
   |---|---|
   | `DATABASE_URL` | La Internal Database URL del paso 1 |
   | `ADMIN_TOKEN` | Una clave larga y al azar (30 caracteres o más). Es la llave de administrador. |
   | `PIN_PEPPER` | Otra clave larga y al azar. **Guárdala en un lugar seguro: si se pierde, todos los PIN dejan de servir y hay que generarlos de nuevo.** |
   | `ALLOWED_ORIGIN` | La dirección de la página, por ejemplo `https://advantageworkforce1284-ux.github.io` |
   | `DEFAULT_EMPRESA` | `DEMO1` (empresa que se usa si el enlace no trae `?e=`) |
   | `UV_THREADPOOL_SIZE` | `8` (opcional; ayuda cuando muchas personas validan el PIN a la vez) |

5. Cuando termine de publicar, abre `https://TU-SERVICIO.onrender.com/salud`. Debe responder `{"ok":true,...}`. Al arrancar, el servidor crea las tablas solo.

## 2. Administrar desde tu computadora

Necesitas Node 20 o más nuevo. En la carpeta del servidor, una vez: `npm install`. Luego, en cada sesión:

```
set CHECADOR_URL=https://TU-SERVICIO.onrender.com
set ADMIN_TOKEN=tu-clave-de-administrador
```

(En Mac o Linux usa `export` en lugar de `set`.)

| Para… | Comando |
|---|---|
| Crear la empresa con datos de la plantilla de Excel | `node admin.js empresa-excel DEMO1 plantilla.xlsx` |
| Cambiar ajustes de una empresa | `node admin.js ajustes DEMO1 medir_distancia=true permitir_reingreso=false min_entre_marcas_seg=120` |
| Poner el texto del aviso de privacidad | `node admin.js ajustes DEMO1 aviso_version=2027-01 aviso_texto="..."` |
| Cargar los empleados de la plantilla | `node admin.js cargar DEMO1 plantilla.xlsx pines-DEMO1.csv` |
| Restablecer el PIN de una persona | `node admin.js pin DEMO1 1001` (o con un PIN: `... pin DEMO1 1001 123456`) |

Al cargar empleados, el sistema genera un PIN de 6 números para cada persona nueva y los guarda en el archivo que indiques. **Entrégalos y borra el archivo**: en la base solo queda la versión cifrada y no se pueden volver a ver. Las filas con error en la columna *Revisión* de la plantilla (CURP, datos faltantes, número repetido) se omiten y se avisa cuáles.

Ajustes disponibles por empresa: `medir_distancia`, `sede_lat`, `sede_lng`, `radio_m`, `precision_max_m`, `min_entre_marcas_seg` (usa 120 en operación real), `max_jornada_horas`, `permitir_reingreso` (por defecto NO), `aviso_version`, `aviso_texto`, `retencion_meses` (por defecto 13), `zona_horaria`.

Cada empresa abre la página con su código: `https://…github.io/checador-web/?e=CODIGO`.

## 3. Cierre mensual y limpieza de la base

La base conserva los meses recientes. Para los meses viejos se sigue este orden y el servidor no deja saltarse pasos:

1. `node admin.js cierre DEMO1 2026-01 cierre-2026-01.csv` → genera el archivo del mes y su **huella** (una firma que cambia si se altera un solo dato).
2. Guarda el archivo en **dos lugares** y entrégalo a la empresa (enlace seguro).
3. `node admin.js acuse DEMO1 2026-01` → registra que se entregó y respaldó.
4. `node admin.js purgar DEMO1 2026-01` → borra de la base ese mes. El servidor solo lo hace si hay acuse, si ya pasó el plazo de retención de la empresa y si los datos siguen idénticos a los del archivo entregado.

La limpieza es definitiva. El plazo de conservación lo debe confirmar cada empresa con su abogado (la ley exige conservar controles de asistencia; el artículo 804 de la Ley Federal del Trabajo es el que se cita, a verificar).

## 4. Qué señala el sistema en cada marca (columna `bandera`)

- `jornada_anterior_sin_salida`: la persona no registró su salida anterior (pasaron más de `max_jornada_horas`).
- `reingreso_mismo_dia`: volvió a entrar el mismo día (solo si la empresa lo permite).
- `dispositivo_compartido`: ese celular lo usó otra persona de la empresa en los últimos 30 días.
- `dispositivo_nuevo`: la persona marcó desde un celular distinto al que venía usando.

La IP se guarda tal como llega en la cabecera `X-Forwarded-For` (la última dirección de la cadena es la que agrega Render y no la puede falsificar quien marca; las anteriores sí). Son avisos para el supervisor, no bloqueos. El código del celular lo genera la página y lo guarda en el navegador: si la persona borra los datos o usa modo incógnito cambia. Conviene mencionarlo en el aviso de privacidad, igual que la IP y la ubicación.

## 4b. Asistencia y jornadas (panel y consola)
El panel de la empresa y la consola de Advantage comparten un módulo con Resumen del día, Jornadas, Semana y límites, Ajustes, Descargar, Reglas y Bitácora. Los cálculos se hacen en el servidor (`analisis.js`); las pantallas son `modulo.js` y `modulo.css`.
- El supervisor ve a su gente y el administrador a toda la empresa; ambos pueden registrar y aprobar ajustes. Los ajustes nunca cambian la marca original.
- Las reglas (tolerancia, comida mínima y máxima, radio, año y tipo de jornada) las cambia el administrador de la empresa (o Advantage desde la consola). Los valores iniciales salen de la hoja Empresa del Excel y, si no hay, de los del diseño.
- Para que retardos y faltas salgan bien, cada persona necesita en el Excel su turno (con hora de entrada en la hoja Turnos), comida (Dentro o Fuera) y días de descanso.
- Los criterios de dobles, triples y comida mínima no son asesoría legal: valídalos con un abogado laboral antes de usarlos para pagar nómina.

## 5. Pruebas

`DATABASE_URL=postgres://… npm test` crea las tablas **borrando todo lo que haya en esa base**: úsalo solo con una base de pruebas. `npm run medir` mide la velocidad.

## 6. Pendiente

- Panel real del supervisor (hoy solo hay la maqueta con datos de ejemplo).
- Reportes por correo (enlace seguro por defecto).
- Que cada persona cambie su propio PIN desde la página.
- Límite de intentos por dirección IP (hoy el bloqueo es por persona: 5 fallos, 15 minutos).
- Cámara con sello en vivo; llaves de acceso del dispositivo (passkeys).
- Espejo opcional en hojas de Google por empresa.
- Monitoreo y alertas (por ejemplo, un aviso si el servicio no responde).
- Revisión legal del aviso de privacidad y de las reglas de horas extra.
