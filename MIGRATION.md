# Migración de ReformaPro a Hogaria

La migración desde el prototipo monolítico `reforma-app.jsx` está completada.
Este archivo resume el destino actual; el prototipo ya no es fuente de verdad.

## Arquitectura vigente

```text
apps/web/        React 18, Vite, interfaz pública y áreas privadas
apps/api/        Controladores, casos de uso e infraestructura
packages/domain/ Reglas, políticas, cálculos y contratos de dominio puros
api/             Entrypoints serverless de Vercel
```

- `packages/domain` no depende de React, Node, PostgreSQL ni HTTP.
- Los casos de uso dependen de puertos; `apps/api/src/bootstrap.ts` conecta la
  infraestructura PostgreSQL, correo, Blob, auditoría y criptografía.
- La autorización se comprueba por rol y recurso en la API. La visibilidad del
  frontend no sustituye esos controles.
- Los nombres npm `@reformapro/*` se conservan por compatibilidad interna; el
  producto y la marca pública son Hogaria.

## Equivalencias principales

| Responsabilidad original | Implementación actual |
| --- | --- |
| Autenticación y sesiones | `apps/api/src/application/use-cases/auth.use-cases.ts` y `apps/web/src/features/auth/` |
| Usuarios, invitaciones y recuperación | `user.use-cases.ts`, `account-activation.use-cases.ts`, `features/auth/` y `features/users/` |
| Presupuestos y versiones | `sales.use-cases.ts`, `estimate-document.use-cases.ts` y `features/sales/` |
| Obras y asignaciones | `project.use-cases.ts`, `project-professionals.use-cases.test.ts` y `features/projects/` |
| Jornadas, tarifas y costes | `work-tracking.use-cases.ts`, `postgresWorkStore.ts` y `features/work/` |
| Control económico y tesorería | `project-finance.use-cases.ts`, `postgresProjectFinanceStore.ts` y `features/finance/` |
| Documentos privados | `file.use-cases.ts`, `professional-document.use-cases.ts`, `blobCleanupQueue.ts` y Vercel Blob |
| Solicitudes comerciales | `solicitud.use-cases.ts` y `features/solicitudes/` |
| Auditoría | `infrastructure/audit/`, repositorios PostgreSQL y `features/audit/` |
| Reglas puras | `packages/domain/src/*.ts` y `packages/domain/src/rules/` |

## Persistencia y migraciones

PostgreSQL es obligatorio en producción. El runner
`apps/api/scripts/migrate.mjs` aplica las migraciones en orden, registra versión
y checksum en `schema_migrations` y usa bloqueo para evitar dos ejecuciones
simultáneas. Los scripts históricos se conservan por compatibilidad, pero el
punto de entrada operativo es:

```bash
npm run db:migrate --workspace @reformapro/api
```

Las migraciones incrementales actuales preservan el histórico de obras y
jornadas, añaden revisión optimista a las órdenes de cambio, mantienen una cola
durable para reconciliar objetos Blob sin metadatos y crean el libro interno de
documentos, caja, conciliaciones y planes de costes. Son compatibles con la
versión anterior durante el despliegue y deben aplicarse antes de activar el
nuevo artefacto. La regularización de contratos e hitos históricos se ejecuta
desde la aplicación y no requiere una migración adicional de esquema.

El runner aplica las migraciones de tesorería en este orden:

1. `project-finance-cash-box.sql` crea la apertura de efectivo y su historial de asignaciones.
2. `project-finance-bank-accounts.sql` crea las cuentas bancarias y su historial de asignaciones.
3. `project-finance-treasury-transfers.sql` registra traspasos internos y sus reversiones.
4. `project-finance-treasury-checks.sql` conserva el histórico de comprobaciones de saldo.

Las cuentas se abren desde Caja real con el saldo contado o verificado en el
extracto. El runner conserva los movimientos existentes para su asignación
manual desde cada fecha de apertura.

El histórico contable incorpora, en ese orden, las migraciones
`project-finance-historical-import.sql` para los apuntes y su revisión,
`project-finance-accounting-staging.sql` para el cuadre auxiliar,
`project-finance-historical-projects.sql` para las fichas sin contrato y
`project-finance-historical-counterparties.sql` para los clientes financieros
sin cuenta vinculados a una obra histórica.

No se deben ejecutar migraciones de producción desde una sesión de desarrollo
sin copia verificada, ventana de cambio y autorización explícita.

## Estado del frontend

- Las rutas privadas se dividen en chunks mediante `React.lazy`.
- `ApiClient` aplica timeout, cancelación y errores de red tipados.
- La sesión respeta la expiración emitida por la API.
- Autenticación y listados de presupuestos validan contratos en runtime.
- Los proyectos paginados se autorizan y filtran por propiedad o asignación en la API.
- Control económico muestra el resumen aunque una comprobación contractual
  histórica requiera revisión, sin convertir esa incidencia en un error global.
- Las imágenes del portfolio tienen derivados responsivos; el vídeo destacado
  usa autoplay silencioso al entrar en pantalla y se pausa al salir.
- Los flujos críticos disponen de pruebas Playwright en Chromium y WebKit.

## Validación vigente

Antes de integrar o desplegar:

```bash
npm run typecheck
npm run test
npm run build
npm run test:browser --workspace @reformapro/web
```

La validación vigente ejecuta las suites de API, web y dominio; las pruebas de
navegador en Chromium y WebKit siguen siendo obligatorias antes del despliegue.
El build de Production comprueba además la configuración crítica antes de
sustituir la versión estable.

## Criterio para cambios nuevos

- Regla o cálculo puro: `packages/domain` con estado efectivo, borrador u
  obsoleto, metadatos de vigencia y validación externa, y tests.
- Orquestación con efectos: `apps/api/src/application/use-cases/`.
- PostgreSQL, correo, Blob o criptografía: `apps/api/src/infrastructure/`.
- HTTP, validación de entrada y DTO: `apps/api/src/interfaces/http/`.
- Pantalla o flujo: `apps/web/src/features/<feature>/`.
- Primitivo reutilizable: `apps/web/src/shared/`.

No se prevé una reescritura a NestJS, TypeORM, JWT o React Query. Cualquier
nueva dependencia o abstracción debe justificar una necesidad medible y entrar
de forma incremental.
