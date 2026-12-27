# Hogaria

Aplicación web para reformas integrales e interiorismo. Incluye una landing
comercial, acceso privado para administración, clientes y profesionales, y una
API con arquitectura por capas y persistencia PostgreSQL.

## Tecnologías

- React 18, TypeScript y Vite.
- Node.js, TypeScript y API HTTP.
- PostgreSQL mediante `pg`.
- Bcrypt para contraseñas.
- Vercel: SPA estática, Blob privado y funciones serverless bajo `/api`.
- Vitest para pruebas unitarias y Playwright para flujos en Chromium/WebKit.

## Estructura

```text
apps/
  web/                 Frontend React/Vite
  api/                 API, casos de uso e infraestructura
packages/
  domain/              Entidades, reglas de negocio y contratos
api/                   Entrypoints serverless para Vercel
```

El paquete `domain` no depende de React, Node, PostgreSQL ni HTTP. La API
conecta controladores, casos de uso y repositorios en `apps/api/src/bootstrap.ts`.

## Requisitos

- Node.js 24.x.
- npm 9 o superior.
- PostgreSQL 16 para persistencia local o una base gestionada para producción.

## Instalación

```bash
npm install
```

Copiar el archivo de entorno de API y completar sus valores:

```powershell
Copy-Item apps/api/.env.example apps/api/.env
```

## Desarrollo local

En terminales separadas:

```bash
npm run dev:api
npm run dev:web
```

La web se sirve normalmente en `http://localhost:5173` y la API en
`http://localhost:3001`. Vite redirige las solicitudes `/api/*` al servidor
local de la API.

## Base de datos

Para iniciar PostgreSQL local con Docker:

```bash
docker compose up -d
npm run db:migrate --workspace @reformapro/api
```

El comando principal aplica de forma idempotente el esquema base y las
ampliaciones de jornadas, notificaciones, flujo comercial, auditoría,
retención histórica y limpieza durable de archivos. Debe ejecutarse una vez
contra cada base antes de publicar código que dependa de cambios de esquema.

La primera ejecución puede crear un administrador usando las variables
`SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` y `SEED_ADMIN_NAME` de `apps/api/.env`.
No uses las credenciales de ejemplo fuera de tu entorno local.

## Comandos

```bash
npm run typecheck
npm run test
npm run build
npm run test:browser --workspace @reformapro/web

npm run typecheck --workspace @reformapro/web
npm run build --workspace @reformapro/web
npm run typecheck --workspace @reformapro/api
npm run db:migrate --workspace @reformapro/api
npm run preflight:database
```

## Variables de entorno

| Variable | Uso |
| --- | --- |
| `DATABASE_URL` | Conexión PostgreSQL. Obligatoria en producción. |
| `RESEND_API_KEY` | Clave de Resend para invitaciones de cuentas y avisos transaccionales. |
| `EMAIL_FROM` | Remitente verificado en Resend, p. ej. `Hogaria <info@hogaria.design>`. |
| `APP_URL` | URL pública, p. ej. `https://www.hogaria.design`. |
| `BLOB_READ_WRITE_TOKEN` | Acceso al almacén privado de documentos. |
| `CLIENT_NOTIFICATIONS_ENABLED` | Debe ser `true` en producción: los avisos por rol usan campana y correo transaccional. |
| `CRON_SECRET` | Secreto de al menos 32 caracteres usado por el cron de Vercel. |
| `NOTIFICATION_RETRY_SECRET` | Secreto alternativo de al menos 32 caracteres, distinto del cron. |
| `HMAC_SECRET` | Secreto de al menos 32 caracteres exclusivo para sesiones. Obligatorio en producción. |
| `SIGNATURE_HMAC_SECRET` | Secreto independiente para emitir sellos de firma. Obligatorio en producción. |
| `SIGNATURE_HMAC_KEY_ID` | Identificador estable de la clave de firma activa. |
| `SIGNATURE_HMAC_PREVIOUS_KEYS` | JSON con claves v3 antiguas que aún deban verificarse. |
| `SIGNATURE_HMAC_LEGACY_V2_SECRET` | Para sellos v2 antiguos: conserva aquí el `HMAC_SECRET` anterior y rota el `HMAC_SECRET` de sesiones; ambos deben quedar distintos. |
| `SIGNATURE_HMAC_LEGACY_V2_USE_SESSION_KEY` | Compatibilidad temporal (`true`) para verificar sellos v2 con la clave de sesión existente cuando el proveedor no permite recuperarla. Las firmas nuevas siguen usando v3. |
| `ACCOUNT_ACCESS_ENCRYPTION_KEY` | Clave base64url independiente de 32 bytes para cifrar en reposo los enlaces de activación y recuperación pendientes. |
| `ALLOWED_ORIGINS` | Orígenes CORS adicionales, separados por comas. |
| `SEED_ADMIN_EMAIL` | Email del administrador inicial. |
| `SEED_ADMIN_PASSWORD` | Contraseña del administrador inicial. |
| `SEED_ADMIN_NAME` | Nombre del administrador inicial. |
| `VITE_API_URL` | URL de API para el frontend. En Vercel puede omitirse para usar `/api`. |
| `VITE_MAINTENANCE_MODE` | Muestra la pantalla de mantenimiento al construir con `true`. Requiere redesplegar y mantener el proyecto activo. |
| `MAINTENANCE_MODE` | Hace que la API responda `503` sin inicializar el runtime durante el mantenimiento planificado. |

## Despliegue en Vercel

El repositorio incluye `vercel.json`, reescrituras para las rutas de la SPA y
funciones serverless en `api/`. Importa el repositorio en Vercel usando la raíz
del proyecto. El build genera primero el bundle CommonJS de la API, valida la
configuración crítica cuando `VERCEL_ENV=production` y después construye la SPA
de Vite. La integración del repositorio publica `main` en Production. Configura
las variables y aplica las migraciones antes de publicar cambios de esquema.

Consulta [VERCEL_DEPLOY.md](VERCEL_DEPLOY.md) para la guía de despliegue.

## Contenido de la landing

El contenido comercial no está repartido por el proyecto:

- Las tarjetas de obras y servicios se editan en
  `apps/web/src/features/solicitudes/portfolio.data.ts`.
- El caso de estudio destacado, textos principales, contacto y formulario se
  encuentran en `apps/web/src/features/solicitudes/components/PublicLanding.tsx`.
- Las imágenes públicas se sirven desde `apps/web/public/images/portfolio/` y
  los recursos de marca desde `apps/web/public/brand/`.
- El caso destacado usa derivados responsivos y orientados. Su vídeo permanece
  silenciado, se reproduce al entrar suficientemente en pantalla y se pausa al
  salir para equilibrar visibilidad y consumo de datos.

Al añadir una obra con caso de estudio, su tarjeta debe enlazar a una sección o
ruta concreta; no debe reutilizarse el destino de otra obra.

## Seguridad y producción

- Producción no permite usar repositorios en memoria: requiere PostgreSQL.
- Las claves de sesión y firma persisten separadas; cada sello nuevo incluye el identificador de su clave.
- CORS se limita a mismo origen y a `ALLOWED_ORIGINS`.
- No subas `apps/api/.env`, credenciales ni secretos al repositorio.
- Las cuentas creadas desde administración nacen inactivas y reciben un enlace
  de activación de un solo uso. El enlace caduca, queda invalidado tras fijar la
  contraseña y solo se envía automáticamente durante el alta inicial. Un
  administrador puede reenviarlo si ha caducado, reactivar una cuenta archivada
  o emitir un enlace de restablecimiento para una cuenta activa; al usarlo se
  revocan las sesiones anteriores. Una cuenta activa también puede solicitar
  de forma autónoma un enlace desde la pantalla de acceso sin revelar si el
  email existe. La entrega se inicia en segundo plano tras responder y conserva
  una copia cifrada en el outbox para reintentos idempotentes.
- Los binarios se guardan en Vercel Blob privado (`BLOB_READ_WRITE_TOKEN`).
  PostgreSQL conserva sus metadatos y clasificación; la API comprueba permisos
  específicos de contrato/factura antes de servir cada descarga. Los documentos
  sensibles antiguos sin clasificar no se muestran a profesionales. Las cargas
  se registran antes de escribirse y una cola con periodo de gracia, referencias
  y backoff recupera eliminaciones incompletas sin borrar archivos válidos.

## Jornadas y costes

El módulo **Jornadas** permite configurar tarifas históricas, registrar fichajes de empleados o partes de colaboradores, revisar/corregir/aprobar y comparar el coste de mano de obra por obra. Los profesionales acceden desde **Mi trabajo**; los clientes no tienen acceso a esos datos.

Antes de habilitarlo, ejecuta la migración principal y configura las tarifas
históricas de cada profesional. Los clientes no acceden a jornadas, tarifas ni
costes internos.

## Control económico y tesorería

Administración dispone de un control interno separado de la contabilidad
oficial: contrato y modificaciones aprobadas, presupuesto de costes,
compromisos, documentos, cobros, pagos y conciliaciones se registran en
céntimos y conservan trazabilidad. Aceptar un presupuesto genera un derecho de
cobro. **Caja real** suma los cobros y pagos confirmados de toda la empresa,
independientemente de los filtros del listado. La conciliación con documentos
imputa cada importe a su obra. Desde **Documentos** o **Previsión de caja → Pagos
pendientes**, Administración puede registrar y conciliar un pago ya realizado,
total o parcial, en una sola operación.

Si el cobro o pago ya figura en **Caja real**, usa **Conciliar** en ese
movimiento, o empieza en **Documentos** o **Previsión de caja** con **Vincular
cobro existente** o **Vincular pago existente**. Si falta el documento, puedes
prepararlo desde **Documentos de obra** con la contraparte del movimiento.
Hogaria propone el importe que permiten ambos saldos y permite ajustarlo. Si
eliges un borrador, se contabiliza y concilia en una sola operación.

En **Control económico → Caja real**, Administración puede abrir una caja de
efectivo y varias cuentas bancarias en euros con el saldo verificado al inicio
de la fecha elegida. Los movimientos confirmados se asignan manualmente y los
anteriores a la apertura quedan fuera del cálculo de esa cuenta.

- **Traspasos internos** registra movimientos ya realizados entre cuentas
  propias o entre banco y efectivo. El importe afecta a ambos saldos y queda
  fuera de los cobros y pagos globales. La reversión conserva el motivo.
- **Comprobaciones de saldo** compara el saldo actual en Hogaria con el
  extracto bancario o el efectivo contado. El historial conserva ambos
  importes, la diferencia, la fecha y el usuario. Un descuadre exige una nota de
  seguimiento y se registra sin generar un ajuste de tesorería.

En **Plan de costes → Justificantes de gasto**, administración puede adjuntar
un ticket o factura, revisar su desglose y registrar el gasto de la obra. La
lectura local de fotos JPG, PNG y WebP se ejecuta en el navegador. Los PDF se
revisan manualmente o con OpenAI si se ha habilitado esa opción y administración
confirma el envío del archivo. Cada línea admite una categoría existente o un
nombre nuevo, que se añade al guardar el desglose y se puede reutilizar mientras
figure en un justificante revisado o confirmado.

Las obras con presupuesto firmado anterior al módulo se regularizan mediante
una acción administrativa explícita. La API reconstruye los importes desde la versión firmada y las
modificaciones aprobadas, conserva sus fechas originales, evita duplicados y
bloquea firmas, importes, saldos iniciales o históricos fiscales incompatibles.
La sincronización de presupuesto completa importes e IVA de hitos antiguos sin
cambiar su estado operativo y recalcula el progreso desde las partidas vigentes.

Desde **Caja real → Importar contabilidad**, Administración asigna cada grupo de
`01_movimientos.csv` a una obra existente o crea su ficha histórica. El
`03_control_por_obra.csv` permite comprobar los recuentos e importes. La revisión
se puede reabrir en **Contabilidad importada** desde la ficha o el resumen
económico de la obra histórica. Desde la ficha también se admite
`04_Obras.csv` y la hoja de presupuesto por partida.

El cotejo permite registrar un cobro o pago confirmado desde el apunte y
confirmar los borradores ya importados. Para registrar un movimiento nuevo,
Administración verifica la contraparte, la fecha, el medio y el soporte. También
puede vincular registros existentes y dar de alta a un cliente financiero sin
cuenta para una obra histórica. La conciliación determina los importes imputados
a la obra.

## Presupuestos: búsqueda y PDF

El filtro de categorías consulta todo el catálogo, con independencia de la
página de partidas. En Administración se pueden incluir las archivadas.
El selector de presupuestos ofrece las categorías con partidas activas,
verificadas y vigentes.

El listado permite buscar, filtrar por estado y recorrer páginas de 20
resultados sin exponer una página siguiente vacía. Las propuestas publicadas
se pueden descargar en PDF. No se envían documentos por correo.
Los importes admiten como máximo dos decimales; cada línea y su IVA se redondean
a céntimos antes de acumular el total. Los avisos automáticos se conservan en la
campana del destinatario y también se envían por correo sin adjuntar documentos.
`CLIENT_NOTIFICATIONS_ENABLED=true` es obligatorio en producción; cada canal
mantiene su propio estado y los fallidos quedan en cola para el cron configurado.

## Fiabilidad del frontend

- Las rutas privadas se cargan bajo demanda para reducir el bundle inicial.
- La sesión local respeta la expiración indicada por la API y elimina las
  credenciales antes de devolver al usuario a la pantalla de acceso.
- Las peticiones HTTP tienen timeout y distinguen timeout, cancelación y fallo
  de red; las descargas disponen de un margen mayor.
- Las respuestas críticas de autenticación y presupuestos se validan en tiempo
  de ejecución antes de llegar a la interfaz.
- Los proyectos paginados se filtran en servidor: propiedad para clientes,
  asignación para profesionales y acceso completo para administración.

## Licencia

Proyecto privado de Hogaria.
