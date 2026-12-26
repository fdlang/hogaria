# Despliegue en Vercel

Este repositorio se despliega como un único proyecto: Vite genera la SPA y la
función `api/index.ts` sirve la API en el mismo dominio bajo `/api`.

## Configuración

1. Importa el repositorio en Vercel con la raíz del repositorio, no `apps/web`.
2. Vercel leerá `vercel.json`, instalará los workspaces, generará el bundle
   serverless de la API y construirá `@reformapro/web`. En Production, el build
   valida las variables críticas y falla antes de sustituir la versión estable
   si falta alguna.
3. Crea una base PostgreSQL gestionada y aplica las migraciones incrementales antes de publicar:
   `npm run db:migrate --workspace @reformapro/api`.

   El runner principal aplica de forma idempotente el esquema base y todas las
   ampliaciones incluidas en el repositorio. El lote de tesorería incorpora
   caja de efectivo, cuentas bancarias, traspasos internos y comprobaciones de
   saldo. Consulta el [orden de migraciones](./MIGRATION.md#persistencia-y-migraciones)
   y ejecuta el runner desde el entorno operativo autorizado.
   A continuación ejecuta `npm run preflight:production`: esta comprobación es
   de solo lectura y bloquea el despliegue si faltan migraciones, las sumas de
   control no coinciden o hay firmas históricas sin una clave verificable.
   Si los secretos están protegidos exclusivamente en Vercel, usa
   `npm run preflight:database`; comprueba Neon en modo de solo lectura y deja
   la validación de secretos a la barrera del build de Production.
4. Configura estas variables para Preview y Production:

   - `DATABASE_URL`: URL de PostgreSQL gestionado.
   - `RESEND_API_KEY`: clave API de Resend para invitaciones, recuperación de cuentas y avisos transaccionales.
   - `EMAIL_FROM`: remitente verificado, por ejemplo `Hogaria <info@hogaria.design>`.
   - `APP_URL`: `https://www.hogaria.design`.
   - `HMAC_SECRET`: secreto aleatorio de al menos 32 caracteres, exclusivo para sesiones.
   - `SIGNATURE_HMAC_SECRET`: secreto distinto para firmas, de al menos 32 caracteres.
   - `SIGNATURE_HMAC_KEY_ID`: identificador de la clave de firma activa (por ejemplo, `sig-2026-09`).
   - `SIGNATURE_HMAC_PREVIOUS_KEYS`: objeto JSON con claves v3 anteriores que
     todavía deban verificar firmas históricas.
   - `SIGNATURE_HMAC_LEGACY_V2_SECRET`: si existen sellos v2, copia aquí el antiguo `HMAC_SECRET` y rota simultáneamente `HMAC_SECRET`; la rotación cierra las sesiones actuales y deja ambas claves separadas.
   - `SIGNATURE_HMAC_LEGACY_V2_USE_SESSION_KEY`: alternativa temporal con valor `true` si el secreto anterior está oculto y no puede copiarse. Solo verifica sellos v2 existentes; las firmas nuevas usan la clave v3 independiente.
   - `ACCOUNT_ACCESS_ENCRYPTION_KEY`: clave base64url independiente de 32 bytes
     para la cola de accesos. No reutilices secretos de sesión, firma o cron.
   - `ALLOWED_ORIGINS`: dominios adicionales autorizados, separados por comas.
     El dominio del propio despliegue se admite automáticamente.
   - `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_NAME`: opcionales,
     sólo para crear el primer administrador.
   - `VITE_API_URL`: opcional. Déjalo vacío para usar `/api` en el mismo dominio.
   - `VITE_MAINTENANCE_MODE`: `true` muestra la pantalla de mantenimiento en
     toda la web. Es una variable de compilación: cada cambio requiere un nuevo
     despliegue y el proyecto debe permanecer activo.
   - `MAINTENANCE_MODE`: `true` hace que la API responda `503` sin inicializar
     el runtime, salvo el endpoint interno que procesa las colas.
   - `BLOB_READ_WRITE_TOKEN`: obligatorio para documentos privados.
   - `CLIENT_NOTIFICATIONS_ENABLED`: debe ser `true` en Production; el preflight
     bloquea el despliegue si campana y correo no quedan habilitados conjuntamente.
   - `CRON_SECRET`: secreto aleatorio de al menos 32 caracteres usado por el cron de Vercel.
   - `NOTIFICATION_RETRY_SECRET`: secreto alternativo de al menos 32 caracteres, distinto del cron, si se usa el workflow de GitHub.

   En GitHub Actions configura la variable `NOTIFICATION_RETRIES_ENABLED=true`,
   la variable `APP_URL=https://www.hogaria.design` y el secreto
   `NOTIFICATION_RETRY_SECRET` con el mismo valor configurado en Vercel. El
   workflow procesa cada 15 minutos los correos que no pudo entregar el fast
   path; el cron diario de Vercel es solo la última red de seguridad.

## Activar jornadas y costes

Ejecuta la migración principal primero en una rama de prueba de Neon y después,
con copia verificada, en la base objetivo. Despliega API y web juntas, configura
las tarifas históricas por profesional y comprueba entrada, pausa, salida,
aprobación y costes con cuentas de prueba. No borres datos históricos para
repetir la migración.

Antes de desplegar, configura Resend, `APP_URL` con HTTPS, el secreto del cron y
`CLIENT_NOTIFICATIONS_ENABLED=true`; producción no admite desactivar este canal.
Los presupuestos solo se descargan: los avisos no adjuntan PDF. La recuperación
de contraseña intenta entregar el correo inmediatamente con una tarea
serverless posterior a la respuesta. El workflow de 15 minutos y el cron diario
reintentan de forma independiente los eventos y correos pendientes y completan
las eliminaciones Blob registradas en la cola durable.

Para activar el cifrado de accesos existentes, programa mantenimiento, detén
temporalmente el procesamiento de colas, configura
`ACCOUNT_ACCESS_ENCRYPTION_KEY` y ejecuta una sola vez
`npm run account-access:encrypt --workspace @reformapro/api` desde un job
operativo autorizado. El comando exige confirmación explícita, es idempotente
y modifica datos: pruébalo antes en una copia local y no lo lances desde una
sesión de desarrollo contra producción. Ejecuta después el preflight y despliega
el mismo artefacto antes de reanudar las colas.

## Publicación y verificación

La integración Git de Vercel publica `main` en Production. Antes del push deben
pasar `npm run typecheck`, `npm run test`, `npm run build` y las pruebas de
navegador del frontend. Aplica primero las migraciones y ejecuta
`npm run preflight:database`; solo entonces publica el mismo commit. Tras el
push, comprueba que el despliegue esté `Ready`,
que los alias `hogaria.design` y `www.hogaria.design` apunten a esa versión y
realiza una comprobación funcional de landing, acceso y una ruta `/api`.
Si el despliegue modifica Control económico, verifica además una obra nueva y
otra histórica: el resumen debe cargar, el contrato pendiente debe ofrecer una
vista previa antes de incorporarse y **Sincronizar presupuesto** debe recuperar
los importes de las partidas sin cambiar los hitos ya completados. Estas
regularizaciones de datos JSON no añaden una migración de esquema.

Para validar Caja real con los primeros datos de la empresa:

1. Registra la apertura de efectivo con el importe contado y la apertura
   bancaria con un saldo cotejado con el extracto al inicio de la fecha elegida.
2. Asigna un movimiento confirmado existente a su cuenta y verifica que el
   saldo de la cuenta refleje el importe y que el total global siga cuadrando.
3. Si hay un traspaso real entre cuentas propias, comprueba los dos saldos y
   el histórico del traspaso. Guarda una comprobación contra el extracto o el
   recuento y añade una nota si existe una diferencia.

Para comprobar la lectura local, abre un justificante ficticio JPG, PNG o WebP
y verifica que Hogaria muestre el texto reconocido y permita corregir el
desglose. Esta opción usa los recursos OCR del propio despliegue. Conserva
`OPENAI_API_KEY` como secreto del servidor si se quiere guardar la configuración
para el futuro y usa `EXPENSE_AI_ENABLED=false` para dejar desactivado OpenAI.
Los justificantes de más de 3 MiB y hasta 5 MB se suben directamente a Blob privado, con autorización de administración. La lectura local y la subida directa reutilizan el esquema existente.

## Modo de mantenimiento

No pauses el proyecto en Vercel para mostrar la pantalla de Hogaria: una pausa
produce `DEPLOYMENT_PAUSED` antes de que se ejecute la aplicación. Configura
`VITE_MAINTENANCE_MODE=true` y `MAINTENANCE_MODE=true` en Production y
redespliega la versión actual. Para recuperar el servicio, cambia ambos valores
a `false` (o elimina las variables) y redespliega. El modo evita restaurar
sesiones y crear clientes de API en el navegador; la API devuelve un `503`
no cacheable con tiempo de reintento.

## Garantías incluidas

- Las rutas `/api/*` se envían a la función serverless.
- Las rutas de la SPA se reescriben a `index.html`.
- Producción falla al arrancar si faltan PostgreSQL o el secreto HMAC.
- No se inicia un proceso HTTP persistente dentro de Vercel.
- Cabeceras básicas de protección se aplican al despliegue.
- `VITE_MAINTENANCE_MODE=true` aporta una pantalla propia sin depender del plan
  de Vercel. `apps/web/public/503.html` queda como página de error estática para
  planes con errores personalizados; sustituir `DEPLOYMENT_PAUSED` desde la
  plataforma requiere Vercel Enterprise.

Los archivos binarios usan Vercel Blob privado. Sin `BLOB_READ_WRITE_TOKEN`, las
cargas y descargas privadas deben considerarse no disponibles.
