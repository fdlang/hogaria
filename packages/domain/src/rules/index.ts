export type RuleOrigin = "legal_fiscal" | "business" | "technical" | "security";
export type FunctionalOwner = "direccion" | "comercial" | "operaciones" | "administracion" | "seguridad";
export type RuleStatus = "effective" | "draft" | "obsolete";
export type ExternalValidationStatus = "not_required" | "pending" | "validated";

export interface RuleMetric {
  id: string;
  meaning: string;
  source: "audit_log" | "database" | "not_instrumented";
}

export interface BusinessRuleMetadata {
  id: `HOG-${string}`;
  description: string;
  origin: RuleOrigin;
  owner: FunctionalOwner;
  status: RuleStatus;
  validationStatus: ExternalValidationStatus;
  reviewedAt: `${number}-${number}-${number}`;
  assumption: string;
  validScale: string;
  validFrom: `${number}-${number}-${number}`;
  validUntil: `${number}-${number}-${number}` | null;
  nextReview: `${number}-${number}-${number}`;
  externalValidation?: "gestor" | "asesoria_juridica" | "dpd" | "gestor_y_dpd";
  validatedAt?: `${number}-${number}-${number}`;
  blockedReason?: string;
  obsoleteReason?: string;
  supersededBy?: `HOG-${string}`;
  metrics: readonly RuleMetric[];
  implementation: readonly string[];
  tests: readonly string[];
}

const metric = (id: string, meaning: string, source: RuleMetric["source"] = "not_instrumented"): RuleMetric => ({ id, meaning, source });

export const BUSINESS_RULES_REVIEWED_AT = "2026-12-12" as const;

type RuleDefinition = Omit<BusinessRuleMetadata, "status" | "validationStatus" | "reviewedAt"> &
  Partial<Pick<BusinessRuleMetadata, "status" | "validationStatus" | "reviewedAt">>;

const RULE_DEFINITIONS = [
  {
    id: "HOG-SEC-001", description: "Cada actor accede únicamente a proyectos y recursos propios o asignados.", origin: "security", owner: "seguridad",
    assumption: "Los tres roles actuales bastan para expresar propiedad y asignación.", validScale: "Una empresa y hasta miles de proyectos con asignaciones explícitas.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("authorization_denial_rate", "Denegaciones por comprobaciones de propiedad", "audit_log"), metric("cross_tenant_incidents", "Incidentes confirmados de acceso ajeno")],
    implementation: ["packages/domain/src/services/index.ts", "packages/domain/src/repositories/index.ts", "apps/api/src/application/use-cases/project.use-cases.ts", "apps/api/src/application/use-cases/file.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts"],
    tests: ["apps/api/src/application/use-cases/security-regressions.test.ts", "apps/api/src/application/use-cases/project-professionals.use-cases.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-SEC-002", description: "Los documentos se muestran según rol y clasificación, manteniendo contratos, facturas y reservados fuera del profesional.", origin: "security", owner: "seguridad",
    assumption: "Cinco clasificaciones cubren el ciclo documental actual.", validScale: "Hasta cientos de documentos por obra sin permisos individuales por archivo.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("document_access_denial_rate", "Descargas denegadas por clasificación", "audit_log"), metric("classification_correction_rate", "Documentos reclasificados tras su carga")],
    implementation: ["apps/api/src/application/use-cases/file.use-cases.ts"], tests: ["apps/api/src/application/use-cases/audit-regressions.test.ts", "apps/api/src/application/use-cases/security-regressions.test.ts"],
  },
  {
    id: "HOG-SEC-003", description: "El alta, la reactivación y la recuperación autónoma reservan de forma atómica un único enlace vigente, de un solo uso y con entrega inmediata desacoplada y duradera, sin revelar si el email existe.", origin: "security", owner: "seguridad",
    assumption: "El correo es el canal verificado de incorporación y recuperación; el administrador nunca conoce la contraseña, el fast path serverless cubre la entrega normal y el procesador periódico de 15 minutos permanece habilitado como respaldo de fallos ambiguos.", validScale: "Altas y recuperaciones por lotes moderados, con límites por IP y cuenta, hasta cinco intentos dentro de la ventana idempotente del proveedor y una validez de 24 horas.", validFrom: "2026-09-20", validUntil: null, nextReview: "2027-03-11",
    metrics: [metric("activation_expiry_rate", "Invitaciones caducadas sin activación", "database"), metric("account_access_outbox_backlog", "Accesos pendientes o fallidos en la cola duradera", "database"), metric("duplicate_identity_attempt_rate", "Altas duplicadas bloqueadas")],
    implementation: ["api/[...].ts", "api/_handler.ts", "apps/api/src/main.ts", "apps/api/src/application/use-cases/account-activation.use-cases.ts", "apps/api/src/infrastructure/database/activationTokenRepositories.ts", "apps/api/src/infrastructure/email/resendTransactionalEmail.ts", "apps/api/database/account-access-outbox.sql", "apps/web/src/features/auth/components/ForgotPasswordPage.tsx"], tests: ["apps/api/src/application/use-cases/account-activation.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-SEC-005", description: "La documentación laboral del profesional es privada y solo la administra el rol de administración.", origin: "security", owner: "seguridad",
    assumption: "La documentación laboral no forma parte de la documentación técnica compartida de una obra.", validScale: "Una empresa con profesionales internos y autónomos; revisar al incorporar RR. HH. externo.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("professional_document_access_denial_rate", "Accesos no administrativos bloqueados", "audit_log"), metric("professional_document_delete_rate", "Documentos laborales eliminados", "database")],
    implementation: ["apps/api/src/application/use-cases/professional-document.use-cases.ts"], tests: ["apps/api/src/application/use-cases/professional-document.use-cases.test.ts"],
  },
  {
    id: "HOG-SEC-006", description: "Las asignaciones de profesionales son operativa interna y nunca se exponen al cliente.", origin: "security", owner: "operaciones",
    assumption: "El cliente necesita conocer el avance y los responsables comunicados, no la planificación interna de personal.", validScale: "Una empresa con equipos propios y autónomos asignados individualmente.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("client_assignment_exposure_incidents", "Respuestas a clientes que contienen asignaciones internas"), metric("assignment_visibility_denial_rate", "Accesos bloqueados a datos internos de asignación", "audit_log")],
    implementation: ["apps/api/src/interfaces/http/projectController.ts", "apps/web/src/features/projects/components/ProjectDetail.tsx"], tests: ["apps/api/src/application/use-cases/security-regressions.test.ts", "apps/web/e2e/commercial-workflow.browser.ts"],
  },
  {
    id: "HOG-SEC-008", description: "Una carga binaria sin metadatos se elimina o conserva su clave en una cola durable; toda operación de almacenamiento privado tiene un tiempo máximo acotado.", origin: "security", owner: "seguridad",
    assumption: "El almacenamiento de objetos y PostgreSQL no ofrecen una transacción distribuida común, y el proveedor externo puede quedar lento o no responder.", validScale: "Cargas privadas por Base64 de hasta 3 MiB y justificantes de administración de hasta 5 MB por subida directa autorizada desde 2026-12-26. El archivo se valida antes de registrarlo. La cola elimina cargas abandonadas.", validFrom: "2026-10-13", validUntil: null, nextReview: "2027-01-13",
    metrics: [metric("orphan_blob_cleanup_backlog", "Objetos pendientes de limpieza", "database"), metric("orphan_blob_cleanup_failure_rate", "Reintentos de limpieza fallidos")],
    implementation: ["apps/api/src/application/use-cases/file.use-cases.ts", "apps/api/src/application/use-cases/deletion-retry.use-cases.ts", "apps/api/src/infrastructure/storage/vercelBlobFileStorage.ts", "apps/api/database/blob-cleanup-outbox.sql"], tests: ["apps/api/src/application/use-cases/security-regressions.test.ts", "apps/api/src/application/use-cases/deletion-retry.use-cases.test.ts", "apps/api/src/infrastructure/storage/vercelBlobFileStorage.test.ts"],
  },
  {
    id: "HOG-SEC-009", description: "El inicio de sesión no revela si una identidad existe y ejecuta una verificación de contraseña equivalente también para cuentas inexistentes.", origin: "security", owner: "seguridad",
    assumption: "Un mensaje uniforme no basta si el tiempo de respuesta permite enumerar cuentas.", validScale: "Miles de identidades con bcrypt y límites por cuenta e IP; revisar al adoptar identidad federada.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-03-06",
    metrics: [metric("login_identity_timing_variance", "Diferencia temporal entre identidades existentes e inexistentes"), metric("login_enumeration_incidents", "Incidentes confirmados de enumeración")],
    implementation: ["apps/api/src/application/use-cases/auth.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts", "apps/api/src/infrastructure/database/inMemoryRepositories.ts"], tests: ["apps/api/src/application/use-cases/auth.use-cases.test.ts"],
  },
  {
    id: "HOG-SEC-010", description: "Los enlaces de activación o recuperación pendientes de correo se cifran en reposo con una clave separada y se purgan al entregarse, usarse o caducar.", origin: "security", owner: "seguridad",
    assumption: "El hash permite validar el enlace, pero no permite reconstruirlo para un reintento; el cifrado autenticado limita el impacto de una lectura indebida de la base.", validScale: "La cola de acceso actual; revisar al delegar invitaciones en un proveedor con tokens propios.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-01-06",
    metrics: [metric("account_access_plaintext_secret_count", "Accesos pendientes sin cifrado en reposo", "database"), metric("expired_access_secret_count", "Secretos caducados pendientes de purga", "database")],
    implementation: ["apps/api/src/application/use-cases/account-activation.use-cases.ts", "apps/api/src/infrastructure/database/activationTokenRepositories.ts", "apps/api/scripts/account-access-cipher.mjs", "apps/api/scripts/encrypt-account-access-outbox.mjs", "apps/api/database/account-access-outbox.sql"], tests: ["apps/api/src/application/use-cases/account-activation.use-cases.test.ts", "apps/api/src/infrastructure/database/account-access-cipher.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-USR-001", description: "Siempre debe permanecer al menos un administrador activo.", origin: "security", owner: "direccion",
    assumption: "La continuidad operativa exige conservar al menos una cuenta administrativa activa; recuperar su contraseña por correo no modifica su rol ni su estado.", validScale: "Una empresa con uno o varios administradores.", validFrom: "2026-09-20", validUntil: null, nextReview: "2027-03-11",
    metrics: [metric("last_admin_block_count", "Intentos bloqueados de desactivar al último administrador", "audit_log"), metric("active_admin_count", "Administradores activos", "database")],
    implementation: ["apps/api/src/application/use-cases/user.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts"], tests: ["apps/api/src/application/use-cases/security-regressions.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-USR-002", description: "Cada email identifica una sola cuenta y su ciclo distingue activación pendiente, cuenta activa y archivo.", origin: "security", owner: "administracion",
    assumption: "El email normalizado es el identificador operativo único de cada persona.", validScale: "Una empresa con miles de identidades; revisar si se incorporan varias organizaciones o identidades federadas.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("duplicate_identity_attempt_rate", "Altas duplicadas bloqueadas", "database"), metric("pending_activation_count", "Cuentas pendientes de activar", "database")],
    implementation: ["apps/api/src/application/use-cases/user.use-cases.ts", "apps/api/database/professional-users.sql"], tests: ["apps/api/src/application/use-cases/account-activation.use-cases.test.ts"],
  },
  {
    id: "HOG-USR-003", description: "La profesión es obligatoria y exclusiva del rol profesional; el teléfono es opcional, pero si se informa debe tener formato español válido.", origin: "business", owner: "administracion",
    assumption: "Una profesión controlada permite asignaciones coherentes y el teléfono se usa como canal operativo secundario, no como identidad.", validScale: "Una empresa con el catálogo actual de oficios y teléfonos españoles; revisar al operar en otros países o admitir varios oficios por persona.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-03-06",
    metrics: [metric("user_contact_validation_error_rate", "Altas o cambios rechazados por profesión o teléfono"), metric("professional_missing_trade_count", "Profesionales sin oficio válido", "database")],
    implementation: ["packages/domain/src/contact.ts", "packages/domain/src/entities/index.ts", "apps/api/src/application/use-cases/user.use-cases.ts"], tests: ["apps/api/src/application/use-cases/security-regressions.test.ts"],
  },
  {
    id: "HOG-COM-001", description: "Una solicitud se convierte de forma idempotente en una única oportunidad.", origin: "business", owner: "comercial",
    assumption: "Cada solicitud de la landing representa una intención comercial diferenciada.", validScale: "Hasta decenas de miles de solicitudes con clave de origen única.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("request_conversion_rate", "Solicitudes convertidas en oportunidad", "database"), metric("duplicate_conversion_count", "Intentos duplicados evitados")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts"], tests: ["apps/api/src/infrastructure/database/audit-transactions.test.ts", "apps/web/e2e/commercial-workflow.browser.ts"],
  },
  {
    id: "HOG-EST-001", description: "Los borradores y costes internos de una propuesta nunca son visibles para el cliente.", origin: "security", owner: "comercial",
    assumption: "La propuesta pública y el cálculo interno comparten estructura pero tienen audiencias distintas.", validScale: "Miles de propuestas paginadas con separación por propietario.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("draft_exposure_incidents", "Incidentes de exposición de borradores o costes"), metric("proposal_visibility_denial_rate", "Accesos denegados a propuestas ajenas", "audit_log")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/application/use-cases/estimate-document.use-cases.test.ts"],
  },
  {
    id: "HOG-EST-002", description: "Cada versión enviada de una propuesta es inmutable y conserva su histórico descargable.", origin: "business", owner: "comercial",
    assumption: "La trazabilidad de lo ofrecido prevalece sobre editar una versión ya comunicada.", validScale: "Decenas de versiones por propuesta; requiere archivado si el histórico crece sin límite.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("proposal_revision_rate", "Versiones creadas por propuesta", "database"), metric("published_version_mutation_attempts", "Intentos bloqueados de modificar versiones publicadas", "audit_log")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/database/commercial-workflow.sql"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-EST-003", description: "Solo el cliente propietario puede firmar la versión vigente, enviada y sellada criptográficamente antes de que venza su validez calculada desde el envío.", origin: "security", owner: "comercial",
    assumption: "La contraseña y una firma manuscrita con trazo visible forman parte de la evidencia de aceptación. Una versión caducada solo se recupera mediante una nueva revisión.", validScale: "Contratación B2C de una sociedad, con cómputo temporal absoluto desde enviadoAt. Revisar con asesoría jurídica si cambia el nivel de firma exigido.", validFrom: "2026-09-20", validUntil: null, reviewedAt: "2026-12-26", nextReview: "2027-03-26",
    metrics: [metric("signature_failure_rate", "Intentos de firma fallidos", "audit_log"), metric("expired_signature_attempts", "Firmas bloqueadas por caducidad", "audit_log")],
    externalValidation: "asesoria_juridica",
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/src/infrastructure/crypto/crypto.service.ts"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-EST-004", description: "Solo una propuesta firmada puede convertirse explícitamente en proyecto.", origin: "business", owner: "comercial",
    assumption: "La firma es el único hito comercial que autoriza abrir la obra.", validScale: "Flujo lineal sin adjudicaciones parciales ni múltiples proyectos por propuesta.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("signed_to_project_conversion_rate", "Propuestas firmadas convertidas", "database"), metric("conversion_exception_rate", "Conversiones bloqueadas o rectificadas", "audit_log")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-EST-005", description: "Cada presupuesto nuevo recibe una referencia compacta, legible y técnicamente única sin alterar referencias históricas.", origin: "technical", owner: "comercial",
    assumption: "Una referencia de 22 caracteres con año y 64 bits aleatorios equilibra legibilidad y unicidad sin exponer el volumen comercial.", validScale: "Hasta un millón de presupuestos con restricción única en base de datos; revisar si se exige numeración secuencial externa.", validFrom: "2026-10-10", validUntil: null, nextReview: "2027-01-10",
    metrics: [metric("estimate_reference_collision_count", "Colisiones de referencia rechazadas por la base de datos", "database"), metric("estimate_reference_manual_correction_rate", "Referencias corregidas manualmente")],
    implementation: ["packages/domain/src/estimate-reference.ts", "apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["packages/domain/src/estimate-reference.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-EST-006", description: "Cada partida procedente del catálogo conserva referencia, versión y precio base; cualquier ajuste exige un motivo.", origin: "business", owner: "comercial",
    assumption: "La trazabilidad del precio reduce errores sin impedir ajustes justificados por el alcance real.", validScale: "Una tarifa comercial versionada y miles de presupuestos; revisar al incorporar listas por cliente o zona.", validFrom: "2026-10-11", validUntil: null, nextReview: "2027-01-11",
    metrics: [metric("catalog_price_override_rate", "Partidas cuyo precio se separa del catálogo", "database"), metric("catalog_stale_version_rate", "Partidas guardadas con una versión anterior del precio")],
    implementation: ["packages/domain/src/entities/index.ts", "apps/api/src/application/use-cases/estimate-validation.ts"], tests: ["apps/api/src/application/use-cases/audit-regressions.test.ts"],
  },
  {
    id: "HOG-EST-007", description: "La edición crea un borrador persistente, lo guarda automáticamente y rechaza versiones obsoletas antes de sobrescribirlas.", origin: "technical", owner: "comercial",
    assumption: "Varios administradores o pestañas pueden editar presupuestos y una interrupción no debe hacer perder el trabajo ya válido.", validScale: "Varios gestores comerciales y miles de borradores; revisar si se incorpora edición colaborativa en tiempo real.", validFrom: "2026-10-11", validUntil: null, nextReview: "2027-01-11",
    metrics: [metric("estimate_autosave_failure_rate", "Guardados automáticos fallidos", "not_instrumented"), metric("estimate_edit_conflict_rate", "Ediciones rechazadas por versión obsoleta", "not_instrumented")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts", "apps/web/src/features/sales/components/SalesPipeline.tsx"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/interfaces/http/salesController.test.ts"],
  },
  {
    id: "HOG-EST-008", description: "Todo presupuesto nuevo propone observaciones editables que distinguen estimaciones, plazos condicionados y forma de pago.", origin: "business", owner: "comercial",
    assumption: "Un texto inicial homogéneo reduce omisiones, pero debe adaptarse al alcance definitivo antes de publicar la propuesta.", validScale: "Operación en Madrid con fabricación dependiente de proveedores; revisar al cambiar condiciones comerciales o zonas de servicio.", validFrom: "2026-10-11", validUntil: null, nextReview: "2027-01-11", externalValidation: "asesoria_juridica",
    metrics: [metric("estimate_default_terms_edit_rate", "Presupuestos que modifican las observaciones predeterminadas", "not_instrumented"), metric("estimate_terms_rectification_rate", "Rectificaciones motivadas por observaciones o condiciones ambiguas", "not_instrumented")],
    implementation: ["packages/domain/src/estimate-defaults.ts", "apps/web/src/features/sales/components/SalesPipeline.tsx"], tests: ["packages/domain/src/estimate-defaults.test.ts"],
  },
  {
    id: "HOG-EST-009", description: "Las partidas con importe aún no confirmado se marcan explícitamente y conservan el aviso en la propuesta y el PDF.", origin: "business", owner: "comercial",
    assumption: "Distinguir visualmente una estimación evita que el cliente interprete como definitivo un importe todavía sujeto a medición, diseño o materiales.", validScale: "Todo presupuesto con partidas provisionales; revisar si se incorpora un flujo formal de conversión a precio confirmado.", validFrom: "2026-10-11", validUntil: null, nextReview: "2027-01-11", externalValidation: "asesoria_juridica",
    metrics: [metric("pending_estimate_line_rate", "Partidas publicadas pendientes de confirmación", "database"), metric("pending_estimate_rectification_rate", "Rectificaciones relacionadas con importes provisionales", "not_instrumented")],
    implementation: ["packages/domain/src/entities/index.ts", "apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/src/infrastructure/documents/estimatePdf.ts", "apps/web/src/features/sales/components/SalesPipeline.tsx"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/application/use-cases/audit-regressions.test.ts", "apps/web/e2e/catalog.browser.ts"],
  },
  {
    id: "HOG-EST-010", description: "Duplicar un presupuesto crea un borrador independiente sin firma, histórico ni referencia de cliente heredados.", origin: "business", owner: "comercial",
    assumption: "Reutilizar alcance y partidas reduce el tiempo de preparación sin confundir documentos contractuales ni versiones enviadas.", validScale: "Equipos comerciales que reutilizan propuestas dentro de una oportunidad todavía abierta.", validFrom: "2026-10-12", validUntil: null, nextReview: "2027-01-12",
    metrics: [metric("estimate_duplicate_rate", "Presupuestos iniciados mediante duplicación", "audit_log"), metric("estimate_duplicate_rectification_rate", "Duplicados rectificados por contenido heredado", "not_instrumented")],
    implementation: ["packages/domain/src/estimate-duplication.ts", "apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["packages/domain/src/estimate-duplication.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-EST-011", description: "Cada plantilla rápida solicita únicamente las mediciones propias de su alcance y asigna cada medida a su partida correspondiente.", origin: "business", owner: "comercial",
    assumption: "Un formulario contextual reduce errores de medición sin sustituir la revisión profesional de las partidas importadas.", validScale: "Plantillas de baño, cocina y armarios del catálogo vigente en Madrid; revisar al añadir nuevas tipologías o unidades.", validFrom: "2026-10-12", validUntil: null, nextReview: "2027-01-12",
    metrics: [metric("estimate_template_completion_rate", "Plantillas iniciadas que se añaden al presupuesto", "not_instrumented"), metric("estimate_template_quantity_rectification_rate", "Cantidades importadas que el administrador corrige", "not_instrumented")],
    implementation: ["packages/domain/src/catalog-pricing.ts", "apps/web/src/features/catalog/CatalogPicker.tsx"], tests: ["packages/domain/src/catalog-pricing.test.ts", "apps/web/src/features/catalog/catalog-templates.test.ts", "apps/web/e2e/catalog.browser.ts"],
  },
  {
    id: "HOG-EST-012", description: "La preparación de partidas separa búsqueda, exploración paginada por categorías y plantillas, y mantiene contraídas las partidas válidas hasta que el administrador decide editarlas.", origin: "business", owner: "comercial",
    assumption: "Reducir decisiones simultáneas y ofrecer búsqueda o exploración disminuye la fatiga sin obligar a conocer la referencia de una partida.", validScale: "Presupuestos con decenas de partidas y catálogos de miles de registros; revisar si se incorpora edición masiva o por teclado.", validFrom: "2026-10-12", validUntil: null, nextReview: "2027-01-12",
    metrics: [metric("estimate_line_edit_rate", "Partidas importadas que necesitan edición manual", "not_instrumented"), metric("estimate_creation_duration", "Tiempo desde apertura hasta borrador guardado", "not_instrumented")],
    implementation: ["apps/web/src/features/catalog/CatalogPicker.tsx", "apps/web/src/features/sales/components/SalesPipeline.tsx"], tests: ["apps/web/e2e/catalog.browser.ts"],
  },
  {
    id: "HOG-EST-013", description: "Solicitar cambios exige un motivo, conserva intacta la versión enviada y abre una revisión independiente antes de volver a publicar.", origin: "business", owner: "comercial",
    assumption: "El rechazo del cliente es una petición de revisión y no autoriza a reescribir el documento que recibió.", validScale: "Varias revisiones por propuesta con una sola versión pública vigente; revisar si se incorpora negociación por partida.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-03-06",
    metrics: [metric("estimate_change_request_rate", "Versiones con cambios solicitados", "database"), metric("estimate_change_request_without_reason", "Solicitudes bloqueadas por falta de motivo", "audit_log")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/web/src/features/sales/components/ClientEstimates.tsx", "apps/web/src/features/sales/components/SalesPipeline.tsx"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/web/e2e/estimates.browser.ts"],
  },
  {
    id: "HOG-PRJ-001", description: "Los proyectos avanzan por transiciones de estado permitidas y solo finalizan al 100 %.", origin: "business", owner: "operaciones",
    assumption: "Planificación, curso, pausa y finalización describen todo el ciclo de obra.", validScale: "Obras sin fases contractuales independientes ni reapertura posterior al cierre.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("project_transition_denial_rate", "Transiciones de estado rechazadas", "audit_log"), metric("project_reopen_requests", "Solicitudes manuales de reapertura")],
    implementation: ["apps/api/src/application/use-cases/project.use-cases.ts"], tests: ["apps/api/src/application/use-cases/project-professionals.use-cases.test.ts"],
  },
  {
    id: "HOG-PRJ-002", description: "Un profesional asignado solo puede completar hitos existentes; el progreso manual se limita a obras históricas sin partidas contractuales.", origin: "security", owner: "operaciones",
    assumption: "La planificación pertenece a administración y la ejecución se reporta desde obra.", validScale: "Equipos pequeños con hitos comunes; no cubre capataces o responsables de equipo.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("professional_update_denial_rate", "Ediciones profesionales rechazadas", "audit_log"), metric("admin_milestone_override_rate", "Correcciones administrativas de hitos")],
    implementation: ["apps/api/src/application/use-cases/project.use-cases.ts", "packages/domain/src/services/index.ts"], tests: ["apps/api/src/application/use-cases/project-professionals.use-cases.test.ts", "apps/api/src/application/use-cases/security-regressions.test.ts"],
  },
  {
    id: "HOG-PRJ-004", description: "Toda actualización, asignación o archivo de una obra exige su revisión vigente y rechaza escrituras concurrentes obsoletas.", origin: "technical", owner: "operaciones",
    assumption: "Administración y profesionales pueden actuar sobre la misma obra desde sesiones distintas.", validScale: "Concurrencia moderada por obra; revisar si se incorpora edición colaborativa en tiempo real.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-03-06",
    metrics: [metric("project_edit_conflict_rate", "Mutaciones de obra rechazadas por revisión obsoleta", "audit_log")],
    implementation: ["apps/api/src/application/use-cases/project.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts"], tests: ["apps/api/src/application/use-cases/project-professionals.use-cases.test.ts", "apps/api/src/application/use-cases/security-regressions.test.ts"],
  },
  {
    id: "HOG-PRJ-005", description: "Cada partida aceptada y cada ampliación aprobada genera un hito contractual; una retirada aprobada lo excluye sin marcarlo como terminado y el progreso pondera solo el alcance vigente.", origin: "business", owner: "operaciones", reviewedAt: "2026-12-13",
    assumption: "El importe sin IVA aproxima mejor el peso real del alcance que contar partidas de tamaños muy distintos, y evita porcentajes globales subjetivos. Las obras históricas conservan como suelo el último avance manual auditado.", validScale: "Obras cuyo alcance ejecutable está descompuesto en partidas; revisar si se incorporan certificaciones parciales por partida.", validFrom: "2026-12-13", validUntil: null, nextReview: "2027-03-13",
    metrics: [metric("contract_milestone_completion_rate", "Partidas contractuales completadas", "database"), metric("legacy_project_sync_rate", "Obras históricas sincronizadas con su presupuesto", "audit_log")],
    implementation: ["packages/domain/src/project-progress.ts", "apps/api/src/application/use-cases/project.use-cases.ts", "apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["packages/domain/src/project-progress.test.ts", "apps/api/src/application/use-cases/project-professionals.use-cases.test.ts"],
  },
  {
    id: "HOG-CHG-001", description: "Una modificación publicada es inmutable y solo amplía o reduce el contrato vigente tras aprobación expresa del cliente.", origin: "business", owner: "comercial",
    assumption: "Toda variación contractual se acepta de forma expresa y el rechazo no altera la obra.", validScale: "Modificaciones independientes sin circuito multinivel de aprobación por importe.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("change_order_approval_rate", "Órdenes aprobadas frente a enviadas", "database"), metric("change_order_correction_rate", "Órdenes que requieren nueva versión")],
    externalValidation: "gestor",
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/database/commercial-workflow.sql"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-CHG-002", description: "La edición de una orden de cambio en borrador rechaza revisiones obsoletas antes de sobrescribir trabajo posterior.", origin: "technical", owner: "comercial",
    assumption: "Más de un administrador o pestaña puede editar el mismo borrador.", validScale: "Edición concurrente ocasional; revisar si se incorpora colaboración en tiempo real.", validFrom: "2026-10-13", validUntil: null, nextReview: "2027-01-13",
    metrics: [metric("change_order_edit_conflict_rate", "Ediciones obsoletas de órdenes rechazadas", "audit_log")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/database/change-order-optimistic-locking.sql"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-CHG-004", description: "Una reducción de alcance solo puede referirse a una partida contractual pendiente, conserva su IVA original y no puede superar el importe de alcance que aún permanece vigente.", origin: "business", owner: "comercial", reviewedAt: "2026-12-13",
    assumption: "Vincular una reducción parcial o total al alcance aceptado evita dobles descuentos, importes negativos arbitrarios y pérdida de trazabilidad.", validScale: "Reducciones de importe sobre partidas no iniciadas; la certificación de cantidades ya ejecutadas y las sustituciones requieren un modelo posterior.", validFrom: "2026-12-13", validUntil: null, nextReview: "2027-03-13",
    metrics: [metric("scope_deduction_approval_rate", "Retiradas aprobadas frente a publicadas", "database"), metric("scope_deduction_validation_denials", "Retiradas bloqueadas por inconsistencia", "audit_log")],
    implementation: ["packages/domain/src/project-progress.ts", "apps/api/src/application/use-cases/sales.use-cases.ts", "apps/web/src/features/sales/components/ChangeOrders.tsx"], tests: ["packages/domain/src/project-progress.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-CHG-003", description: "Archivar una obra inmoviliza sus órdenes de cambio y ninguna revisión obsoleta puede publicarse o resolverse.", origin: "security", owner: "comercial",
    assumption: "El archivo representa un cierre administrativo incompatible con nuevos cambios contractuales.", validScale: "Órdenes independientes por obra; revisar si se incorpora reapertura formal de proyectos.", validFrom: "2026-10-13", validUntil: null, nextReview: "2027-01-13",
    metrics: [metric("archived_change_order_denial_rate", "Cambios contractuales bloqueados tras archivo", "audit_log"), metric("change_order_transition_conflict_rate", "Transiciones rechazadas por revisión obsoleta")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/database/change-order-optimistic-locking.sql"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-WRK-001", description: "Solo un profesional activo y asignado puede iniciar una jornada o enviar un parte en una obra en curso.", origin: "business", owner: "operaciones",
    assumption: "Toda presencia corresponde a una asignación previa y a una obra formalmente iniciada.", validScale: "Plantilla y autónomos identificados individualmente; no cubre subcontratas por cuadrilla.", validFrom: "2026-10-10", validUntil: null, nextReview: "2027-01-10",
    metrics: [metric("unassigned_clock_in_denial_rate", "Fichajes rechazados por falta de asignación", "audit_log"), metric("manual_time_entry_rate", "Partes creados o corregidos manualmente")],
    implementation: ["apps/api/src/application/use-cases/work-tracking.use-cases.ts", "apps/api/database/work-entry-assignment-guard.sql"], tests: ["apps/api/src/application/use-cases/work-tracking.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts", "apps/web/e2e/work.browser.ts"],
  },
  {
    id: "HOG-WRK-002", description: "El empleado registra entrada, pausas y salida; autónomos y subcontratas presentan un parte manual, y solo la aprobación consolida el coste con la tarifa histórica congelada.", origin: "business", owner: "administracion",
    assumption: "El tipo de vinculación determina cómo se declara el trabajo y el coste aprobado debe poder reconstruirse aunque la tarifa cambie posteriormente.", validScale: "Miles de partes mensuales; exige agregados si las estadísticas dejan de ser interactivas.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("time_entry_correction_rate", "Partes rectificados tras envío", "audit_log"), metric("missing_rate_block_rate", "Jornadas bloqueadas por falta de tarifa", "audit_log")],
    externalValidation: "gestor",
    implementation: ["packages/domain/src/work-tracking.ts", "apps/api/src/application/use-cases/work-tracking.use-cases.ts"], tests: ["apps/api/src/application/use-cases/work-tracking.use-cases.test.ts", "apps/api/src/infrastructure/database/postgresWorkStore.test.ts"],
  },
  {
    id: "HOG-WRK-003", description: "Archivar una obra inmoviliza su histórico laboral, salvo cerrar una jornada ya abierta y aprobar o rechazar un parte ya enviado.", origin: "business", owner: "operaciones",
    assumption: "El cierre administrativo no debe dejar una jornada abierta ni impedir decidir costes pendientes, pero tampoco permite reescribir intervalos históricos.", validScale: "Una empresa con revisión individual de partes pendientes al cierre; revisar si se introduce cierre masivo.", validFrom: "2026-10-13", validUntil: null, nextReview: "2027-01-13",
    metrics: [metric("archived_work_pending_rate", "Partes pendientes al archivar una obra", "database"), metric("archived_work_denial_rate", "Cambios laborales rechazados tras archivo", "audit_log")],
    externalValidation: "gestor",
    implementation: ["packages/domain/src/work-tracking.ts", "apps/api/src/application/use-cases/work-tracking.use-cases.ts", "apps/api/database/archived-work-history-hardening.sql"], tests: ["packages/domain/src/work-tracking.test.ts", "apps/api/src/application/use-cases/work-tracking.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-WRK-004", description: "La previsión de horas y coste es interna, solo la modifica administración con motivo y no altera presupuesto, facturación, progreso ni costes aprobados.", origin: "business", owner: "administracion",
    assumption: "La previsión sirve para comparar capacidad y coste real aprobado, no constituye una condición económica para el cliente.", validScale: "Una previsión vigente por obra con histórico de cambios; revisar al incorporar planificación por fase o profesional.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-03-06",
    metrics: [metric("work_budget_revision_rate", "Cambios de previsión laboral", "audit_log"), metric("approved_work_cost_deviation", "Desviación del coste aprobado respecto a la previsión", "database")],
    implementation: ["packages/domain/src/work-tracking.ts", "apps/api/src/application/use-cases/work-tracking.use-cases.ts"], tests: ["apps/api/src/application/use-cases/work-tracking.use-cases.test.ts"],
  },
  {
    id: "HOG-CAT-001", description: "Solo administración mantiene el catálogo. Las categorías se consultan en todas las páginas; la gestión incluye pendientes y permite incluir archivadas, y presupuestos solo ofrece categorías con partidas activas, verificadas y vigentes.", origin: "business", owner: "comercial", reviewedAt: "2026-12-26",
    assumption: "Las categorías agrupan partidas del catálogo común y su disponibilidad depende del contexto de uso. Archivar conserva el histórico comercial.", validScale: "Un mercado y una tarifa comercial; no cubre delegaciones, zonas o listas por cliente.", validFrom: "2026-09-20", validUntil: null, nextReview: "2027-03-26",
    metrics: [metric("catalog_override_rate", "Partidas presupuestadas con precio distinto al catálogo"), metric("catalog_archive_rate", "Partidas archivadas frente a activas", "database")],
    implementation: ["apps/api/src/application/use-cases/catalog.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts", "apps/web/src/features/catalog/CatalogManager.tsx", "apps/web/src/features/catalog/CatalogPicker.tsx"], tests: ["apps/api/src/application/use-cases/catalog.use-cases.test.ts", "apps/web/e2e/catalog.browser.ts"],
  },
  {
    id: "HOG-CAT-002", description: "Solo los precios positivos, contrastados y dentro de vigencia se activan; el resto permanece pendiente o archivado con histórico.", origin: "business", owner: "administracion",
    assumption: "La empresa necesita presupuestar con rapidez sin confundir referencias técnicas de coste con precios de venta no revisados.", validScale: "Una zona tarifaria y una moneda; requiere listas por delegación antes de operar en varios mercados.", validFrom: "2026-10-10", validUntil: null, nextReview: "2027-01-10",
    metrics: [metric("catalog_evidence_coverage", "Partidas activas con fuente y fecha de precio", "database"), metric("catalog_stale_price_rate", "Partidas activas con vigencia vencida", "database"), metric("catalog_price_override_rate", "Precios de catálogo modificados al presupuestar")],
    implementation: ["packages/domain/src/catalog-pricing.ts", "apps/api/database/catalog-governance.sql", "apps/api/src/application/use-cases/catalog.use-cases.ts"], tests: ["packages/domain/src/catalog-pricing.test.ts", "apps/api/src/application/use-cases/catalog.use-cases.test.ts"],
  },
  {
    id: "HOG-CAT-003", description: "Las partidas nuevas calculan su precio desde recursos unitarios, gastos generales y margen, conservando zona y versión.", origin: "business", owner: "comercial",
    assumption: "Una tarifa Madrid y el desglose por unidad permiten presupuestar con rapidez sin inventar ni ocultar el origen del coste.", validScale: "Una zona tarifaria; requiere tarifas por zona antes de operar en otros mercados.", validFrom: "2026-10-10", validUntil: null, nextReview: "2027-01-10",
    metrics: [metric("catalog_decomposition_coverage", "Partidas activas con desglose completo", "database"), metric("catalog_price_revision_rate", "Versiones de precio creadas por periodo", "database")],
    implementation: ["packages/domain/src/catalog-pricing.ts", "apps/api/database/catalog-cost-composition.sql", "apps/api/src/application/use-cases/catalog.use-cases.ts"], tests: ["packages/domain/src/catalog-pricing.test.ts", "apps/api/src/application/use-cases/catalog.use-cases.test.ts", "apps/api/src/infrastructure/database/catalog-pricing.migration.test.ts"],
  },
  {
    id: "HOG-CAT-004", description: "Una edición o archivo de catálogo se rechaza si otra sesión modificó antes la misma partida.", origin: "technical", owner: "administracion",
    assumption: "Puede haber más de una sesión administrativa editando el catálogo y la última escritura silenciosa perdería trabajo o publicaría precios obsoletos.", validScale: "Concurrencia administrativa moderada sobre un catálogo único; revisar si se introduce edición masiva.", validFrom: "2026-10-13", validUntil: null, nextReview: "2027-01-13",
    metrics: [metric("catalog_edit_conflict_rate", "Ediciones de catálogo obsoletas rechazadas", "audit_log")],
    implementation: ["apps/api/src/application/use-cases/catalog.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts", "apps/web/src/features/catalog/CatalogManager.tsx"], tests: ["apps/api/src/application/use-cases/catalog.use-cases.test.ts"],
  },
  {
    id: "HOG-CAT-005", description: "Archivar una partida conserva su histórico y puede señalar una sustituta existente y distinta, junto con una nota de revisión limitada.", origin: "business", owner: "administracion",
    assumption: "Las propuestas históricas deben conservar la referencia original mientras las nuevas altas encuentran una alternativa mantenida.", validScale: "Un catálogo único con cadenas simples de sustitución; revisar antes de permitir equivalencias múltiples o por zona.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-03-06",
    metrics: [metric("catalog_replacement_coverage", "Partidas archivadas con sustituta válida", "database"), metric("catalog_invalid_replacement_denial_rate", "Sustituciones inválidas rechazadas", "audit_log")],
    implementation: ["packages/domain/src/entities/index.ts", "apps/api/src/application/use-cases/catalog.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts"], tests: ["apps/api/src/application/use-cases/catalog.use-cases.test.ts"],
  },
  {
    id: "HOG-FIN-002", description: "Cada obra nueva conserva instantáneas fiscales inmutables de la propuesta firmada y de cada orden aprobada, sin reinterpretar importes históricos.", origin: "legal_fiscal", owner: "administracion",
    assumption: "Base imponible, cuota de IVA y total deben poder reconstruirse exactamente desde los documentos contractuales aceptados.", validScale: "Una entidad fiscal y operaciones en euros; requiere ampliar el modelo antes de admitir otras jurisdicciones, monedas o inversión del sujeto pasivo.", validFrom: "2026-09-25", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("fiscal_snapshot_coverage", "Obras nuevas con instantánea fiscal completa", "database"), metric("fiscal_snapshot_rectification_rate", "Rectificaciones por discrepancias de base, IVA o total", "audit_log")],
    externalValidation: "gestor",
    implementation: ["packages/domain/src/financial.ts", "apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts"], tests: ["packages/domain/src/financial.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-FIN-001", description: "Importes y porcentajes se validan en rangos finitos antes de persistirse.", origin: "technical", owner: "administracion",
    assumption: "Los importes se expresan en euros y dos decimales bastan para la operativa no contable.", validScale: "Presupuestos de hasta 1.000 millones de euros; no sustituye un libro contable.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("financial_validation_error_rate", "Entradas financieras rechazadas", "audit_log"), metric("rounding_rectification_rate", "Rectificaciones atribuibles a redondeo")],
    externalValidation: "gestor",
    implementation: ["packages/domain/src/value-objects/index.ts", "apps/api/src/application/use-cases/estimate-validation.ts", "apps/api/src/application/use-cases/project-validation.ts"], tests: ["apps/api/src/application/use-cases/audit-regressions.test.ts", "apps/api/src/application/use-cases/work-tracking.use-cases.test.ts"],
  },
  {
    id: "HOG-FIN-006", description: "Crear una previsión de coste es idempotente por actor; toda edición avanza la revisión y solo una versión no vacía, revisada e inmutable puede aprobarse.", origin: "technical", owner: "administracion",
    assumption: "Los reintentos de red y la concurrencia entre edición y aprobación no deben duplicar costes, aprobar un conjunto distinto al revisado ni crear una línea base vacía; archivar una obra impide nuevos costes, pero no una cancelación correctiva trazable.", validScale: "Concurrencia administrativa moderada y cualquier volumen de reintentos con una clave única por intención y actor.", validFrom: "2026-12-12", validUntil: null, nextReview: "2027-03-12",
    metrics: [metric("cost_plan_idempotent_retry_rate", "Reintentos de previsiones resueltos sin duplicado", "database"), metric("cost_plan_version_conflict_rate", "Altas rechazadas por versión ya cerrada", "audit_log")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts", "apps/api/database/project-finance-cost-plan-integrity.sql"], tests: ["apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts"],
  },
  {
    id: "HOG-FIN-007", description: "Los derechos de cobro de presupuestos y órdenes de cambio solo nacen del flujo comercial aceptado; el alta manual queda limitada a fuentes operativas autorizadas.", origin: "business", owner: "administracion",
    assumption: "Permitir referencias contractuales libres duplicaría o inventaría saldos ajenos al documento firmado.", validScale: "Un flujo comercial integrado con contabilidad interna; revisar si se importa una contabilidad externa con reconciliación documental.", validFrom: "2026-12-12", validUntil: null, nextReview: "2027-03-12",
    metrics: [metric("manual_contract_receivable_denial_rate", "Altas manuales contractuales rechazadas", "audit_log"), metric("automated_receivable_coverage", "Documentos aceptados con derecho de cobro generado", "database")],
    externalValidation: "gestor",
    implementation: ["apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-NTF-001", description: "Los cambios relevantes generan un aviso persistente y encolan un correo transaccional al rol afectado, salvo contenido reservado o acciones del propio usuario.", origin: "business", owner: "operaciones",
    assumption: "La campana y el correo son canales independientes derivados de un evento duradero; su procesamiento asíncrono nunca cambia el resultado de la operación de negocio que originó el aviso.", validScale: "Miles de usuarios y eventos con entrega por lotes; requiere preferencias y resúmenes antes de elevar sustancialmente la frecuencia.", validFrom: "2026-10-07", validUntil: null, nextReview: "2027-01-07",
    metrics: [metric("notification_channel_delivery_rate", "Entregas aceptadas por canal frente a encoladas", "database"), metric("notification_read_rate", "Avisos leídos frente a visibles", "database"), metric("notification_deduplication_rate", "Eventos duplicados descartados", "database")],
    implementation: ["packages/domain/src/notifications.ts", "apps/api/src/application/notifications/user-notifications.ts", "apps/api/src/infrastructure/database/userNotificationStore.ts", "apps/api/src/interfaces/http/notificationFastPath.ts", "apps/api/src/main.ts", "api/[...].ts", "apps/api/database/app-notifications.sql", "apps/web/src/features/notifications/components/NotificationBell.tsx"], tests: ["packages/domain/src/notifications.test.ts", "apps/api/src/application/notifications/user-notifications.test.ts", "apps/api/src/interfaces/http/notificationFastPath.test.ts"],
  },
  {
    id: "HOG-NTF-002", description: "Las entregas fallidas tienen intentos acotados y solo se reactivan tras comprobar la no entrega, con operador administrativo identificado, operación idempotente y auditoría sin payloads sensibles.", origin: "security", owner: "operaciones",
    assumption: "Reintentar una entrega ambigua sin consultar al proveedor puede duplicar correos, invitaciones o decisiones comunicadas.", validScale: "Las colas actuales de solicitudes, eventos, correo de usuario y acceso; revisar al cambiar de proveedor o ampliar canales.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-01-06",
    metrics: [metric("notification_dead_letter_backlog", "Entregas agotadas pendientes de revisión", "database"), metric("notification_manual_retry_rate", "Reactivaciones manuales confirmadas", "audit_log")],
    implementation: ["apps/api/src/infrastructure/database/userNotificationStore.ts", "apps/api/src/infrastructure/database/activationTokenRepositories.ts", "apps/api/scripts/notification-deadletters.mjs", "apps/api/scripts/notification-deadletters-command.mjs"], tests: ["apps/api/src/application/notifications/user-notifications.test.ts", "apps/api/src/interfaces/http/notificationRetryController.test.ts", "apps/api/src/infrastructure/database/notification-deadletters-command.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-SEC-004", description: "Cerrar sesión o cambiar contraseña, rol o activación revoca todas las sesiones emitidas anteriormente.", origin: "security", owner: "seguridad",
    assumption: "Un contador de sesión por usuario permite revocación inmediata sin almacenar cada token.", validScale: "Una empresa y miles de sesiones; MFA administrativo queda como control adicional antes de ampliar privilegios.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("session_revocation_count", "Sesiones invalidadas por cambios sensibles", "audit_log"), metric("revoked_token_attempt_rate", "Intentos con versiones de sesión antiguas")],
    implementation: ["apps/api/src/application/use-cases/auth.use-cases.ts", "apps/api/src/interfaces/http/authController.ts", "apps/api/src/infrastructure/database/activationTokenRepositories.ts", "apps/api/database/schema.sql", "apps/web/src/features/auth/auth.store.ts", "apps/web/src/shared/lib/api-client.ts"], tests: ["apps/api/src/interfaces/http/authController.test.ts", "apps/api/src/application/use-cases/account-activation.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts", "apps/web/src/features/auth/auth.store.test.ts", "apps/web/src/shared/lib/api-client.test.ts"],
  },
  {
    id: "HOG-GOV-001", description: "Las operaciones económicas de riesgo requieren segregación o un control compensatorio proporcional.", origin: "security", owner: "direccion",
    assumption: "Un único administrador es aceptable solo mientras el volumen no permita separación de funciones.", validScale: "Operación pequeña; los umbrales y el segundo aprobador deben definirse antes de delegar administración.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("same_actor_approval_rate", "Operaciones creadas y aprobadas por el mismo actor"), metric("manual_financial_override_rate", "Sobrescrituras económicas manuales")],
    implementation: ["apps/api/src/application/use-cases/work-tracking.use-cases.ts", "apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["apps/api/src/application/use-cases/work-tracking.use-cases.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-COM-002", description: "Las oportunidades avanzan únicamente por transiciones comerciales válidas y los estados terminales no admiten nuevas propuestas.", origin: "business", owner: "comercial",
    assumption: "Un pipeline lineal cubre la captación actual; crear la primera propuesta inicia el estudio y solo una oportunidad abierta puede firmarse y convertirse en obra.", validScale: "Un equipo comercial; revisar al incorporar responsables, reaperturas o pipelines paralelos.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("opportunity_transition_denial_rate", "Transiciones comerciales rechazadas", "audit_log"), metric("opportunity_reopen_request_rate", "Solicitudes de reapertura manual")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-COM-004", description: "La edición de una oportunidad exige la versión vigente y rechaza sobrescrituras concurrentes.", origin: "technical", owner: "comercial",
    assumption: "Más de un administrador puede gestionar simultáneamente la misma oportunidad.", validScale: "Una empresa con múltiples gestores comerciales y miles de oportunidades.", validFrom: "2026-10-07", validUntil: null, nextReview: "2027-01-07",
    metrics: [metric("opportunity_edit_conflict_rate", "Ediciones comerciales rechazadas por concurrencia", "not_instrumented"), metric("opportunity_overwrite_incidents", "Sobrescrituras concurrentes confirmadas")],
    implementation: ["apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/src/infrastructure/database/postgresRepositories.ts"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/infrastructure/database/repository-patches.test.ts"],
  },
  {
    id: "HOG-COM-005", description: "Una oportunidad puede nacer sin cliente, pero debe vincularse a una cuenta cliente válida antes del primer presupuesto y después no puede reasignarse.", origin: "business", owner: "comercial",
    assumption: "La vinculación estable evita que propuestas, firmas y obras cambien de propietario por una edición posterior.", validScale: "Una oportunidad por necesidad comercial y una cuenta cliente propietaria; revisar si se permiten copropietarios o empresas.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-03-06",
    metrics: [metric("unlinked_opportunity_count", "Oportunidades aún sin cliente", "database"), metric("opportunity_reassignment_denial_rate", "Reasignaciones de cliente bloqueadas", "audit_log")],
    implementation: ["packages/domain/src/entities/index.ts", "apps/api/src/application/use-cases/sales.use-cases.ts"], tests: ["apps/api/src/application/use-cases/security-regressions.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts"],
  },
  {
    id: "HOG-AUD-001", description: "El registro de auditoría es append-only y excluye secretos y texto libre innecesario.", origin: "security", owner: "seguridad",
    assumption: "La trazabilidad técnica debe resistir modificaciones desde la aplicación.", validScale: "Millones de eventos; requiere archivado cuando se apruebe la política de retención.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("audit_mutation_attempts", "Intentos de modificar el histórico", "audit_log"), metric("audit_persist_failure_rate", "Fallos al persistir eventos")],
    implementation: ["apps/api/database/durable-audit.sql", "apps/api/src/infrastructure/audit/audit.subscriber.ts", "apps/api/scripts/notification-deadletters.mjs", "apps/web/src/features/audit/audit-presentation.ts"], tests: ["apps/api/src/infrastructure/database/audit-transactions.test.ts", "apps/web/src/features/audit/audit-presentation.test.ts"],
  },
  {
    id: "HOG-PRV-001", description: "Los datos personales de negocio, auditoría, archivos y colas se conservan por finalidad; ningún borrado automático se activa hasta aprobar su plazo y forma de eliminación o anonimización.", origin: "legal_fiscal", owner: "seguridad",
    assumption: "Los plazos dependen de la finalidad y deben aprobarse con gestor o DPD, incluyendo destinatarios, IP, agente de usuario, payloads de notificación y claves de almacenamiento.", validScale: "Cualquier escala; la ejecución automática queda bloqueada hasta aprobar la matriz de retención completa.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("retention_overdue_records", "Registros que superan el plazo aprobado"), metric("retention_job_failure_rate", "Fallos de eliminación o anonimización")],
    externalValidation: "gestor_y_dpd",
    implementation: ["apps/api/database/schema.sql", "apps/api/database/account-access-outbox.sql", "apps/api/database/notification-outbox.sql", "apps/api/database/app-notifications.sql", "apps/api/database/blob-cleanup-outbox.sql", "apps/web/src/features/legal/components/PrivacyPolicyPage.tsx"], tests: ["apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
  {
    id: "HOG-OPS-001", description: "Los listados operativos se paginan y filtran en servidor; el contrato vigente usa páginas base 1 y mantiene compatibilidad explícita con consumidores base 0 durante la transición.", origin: "technical", owner: "operaciones", reviewedAt: "2026-12-23",
    assumption: "Una página de hasta cien registros mantiene estable el tiempo de respuesta; versionar la semántica evita repetir o saltar registros durante despliegues parciales.", validScale: "Hasta 500 registros por selector y cualquier volumen en listados paginados; antes de superar ese umbral los selectores deben incorporar búsqueda remota.", validFrom: "2026-09-20", validUntil: null, nextReview: "2027-03-23",
    metrics: [metric("list_response_size", "Elementos devueltos por listado"), metric("list_p95_latency", "Latencia p95 de listados")],
    implementation: ["packages/domain/src/repositories/index.ts", "apps/api/src/interfaces/http/pagination.ts", "apps/api/src/interfaces/http/catalogController.ts", "apps/api/src/interfaces/http/salesController.ts", "apps/api/src/interfaces/http/otherControllers.ts", "apps/api/src/interfaces/http/workController.ts", "apps/web/src/features/sales/api/sales.api.ts", "apps/web/src/features/audit/api/audit.api.ts", "apps/web/src/features/work/work.api.ts"], tests: ["apps/api/src/interfaces/http/pagination.test.ts", "apps/api/src/interfaces/http/offsetPaginationControllers.test.ts", "apps/api/src/interfaces/http/salesController.test.ts", "apps/api/src/interfaces/http/workController.test.ts", "apps/web/src/features/sales/api/sales.api.test.ts", "apps/web/src/features/audit/api/audit.api.test.ts", "apps/web/src/features/work/work.api.test.ts"],
  },
  {
    id: "HOG-OPS-002", description: "El mantenimiento controlado por Hogaria muestra una vista explícita y hace que la API responda 503 no cacheable con tiempo de reintento.", origin: "technical", owner: "operaciones",
    assumption: "La aplicación sigue ejecutándose durante un mantenimiento planificado; pausar el despliegue en la plataforma impide que el propio código muestre esa vista.", validScale: "Un despliegue web y API coordinado; revisar antes de separar orígenes o incorporar una página de contingencia externa.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-03-06",
    metrics: [metric("maintenance_activation_count", "Activaciones planificadas del modo mantenimiento"), metric("maintenance_unexpected_error_rate", "Errores distintos de 503 durante mantenimiento")],
    implementation: ["apps/api/src/interfaces/http/maintenance.ts", "apps/api/src/main.ts", "apps/web/src/app/main.tsx", "apps/web/src/features/maintenance/MaintenancePage.tsx"], tests: ["apps/api/src/interfaces/http/maintenance.test.ts", "apps/web/src/features/maintenance/maintenance-config.test.ts"],
  },
  {
    id: "HOG-OPS-003", description: "Los resets destructivos solo apuntan a PostgreSQL local y las migraciones son versionadas, serializadas, atómicas y verificadas por checksum.", origin: "security", owner: "seguridad",
    assumption: "La historia de esquema es inmutable y una migración aplicada nunca se reescribe; toda evolución posterior usa un archivo incremental nuevo.", validScale: "Una base PostgreSQL por entorno y un runner de despliegue; revisar antes de operar varias regiones o bases por cliente.", validFrom: "2026-12-06", validUntil: null, nextReview: "2027-01-06",
    metrics: [metric("migration_checksum_mismatch_count", "Despliegues bloqueados por migraciones alteradas"), metric("non_local_reset_denial_count", "Resets bloqueados contra destinos no locales")],
    implementation: ["apps/api/scripts/database-safety.mjs", "apps/api/scripts/reset-all.mjs", "apps/api/scripts/migrations.mjs", "apps/api/scripts/migrate.mjs"], tests: ["apps/api/src/infrastructure/database/reset-all.test.ts", "apps/api/src/infrastructure/database/migration-runner.test.ts"],
  },
  {
    id: "HOG-OPS-004", description: "Cada petición API recibe un identificador de correlación acotado que se conserva en la respuesta y en los errores técnicos sin registrar datos sensibles.", origin: "technical", owner: "operaciones", reviewedAt: "2026-12-22",
    assumption: "Un identificador opaco permite relacionar una incidencia del usuario con el fallo operativo sin exponer el cuerpo, credenciales ni detalles internos.", validScale: "Una función serverless y un proceso local; revisar al incorporar varios servicios, colas distribuidas o trazas entre regiones.", validFrom: "2026-12-22", validUntil: null, nextReview: "2027-03-22",
    metrics: [metric("uncorrelated_api_error_rate", "Errores técnicos sin identificador de petición"), metric("invalid_inbound_request_id_count", "Identificadores externos descartados por formato no seguro")],
    implementation: ["api/_handler.ts", "apps/api/src/main.ts", "apps/api/src/request-context.ts", "apps/api/src/interfaces/http/request-id.ts", "apps/api/src/interfaces/http/errorMiddleware.ts"], tests: ["apps/api/src/interfaces/http/request-id.test.ts", "apps/api/src/interfaces/http/errorMiddleware.test.ts"],
  },
  {
    id: "HOG-SLA-001", description: "No se comunica un plazo de respuesta comercial que no esté medido y alertado.", origin: "business", owner: "comercial",
    assumption: "Una promesa de servicio solo es válida si existe responsable, reloj y alerta.", validScale: "Cualquier volumen de solicitudes.", validFrom: "2026-09-20", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("lead_first_response_minutes", "Minutos hasta el primer contacto"), metric("lead_sla_breach_rate", "Solicitudes fuera del SLA")],
    implementation: ["apps/web/src/features/solicitudes/components/PublicLanding.tsx"], tests: ["apps/web/src/features/solicitudes/solicitudes.validation.test.ts"],
  },
  {
    id: "HOG-RATE-001", description: "Los límites antiabuso se parametrizan, observan y eliminan sus claves al caducar.", origin: "security", owner: "seguridad",
    assumption: "Umbrales distintos por operación son válidos si están centralizados y medidos; la IP de origen es fiable mientras la API permanezca detrás del edge controlado de Vercel.", validScale: "Tráfico moderado en una región y un proxy de confianza; revisar antes de incorporar otro proxy, despliegues multirregión o claves antiabuso con retención prolongada.", validFrom: "2026-09-20", validUntil: null, nextReview: "2027-03-11",
    metrics: [metric("rate_limit_denial_rate", "Solicitudes denegadas por clase de operación"), metric("expired_rate_key_count", "Claves caducadas pendientes de purga")],
    implementation: ["apps/api/src/main.ts", "apps/api/src/application/use-cases/auth.use-cases.ts", "apps/api/src/infrastructure/database/postgresCooldownGate.ts"], tests: ["apps/api/src/application/use-cases/account-activation.use-cases.test.ts"],
  },
  {
    id: "HOG-SEC-007", description: "La sesion y el navegador aplican una politica defensiva comun sin permitir recursos de terceros no aprobados.", origin: "security", owner: "seguridad",
    assumption: "La aplicacion se sirve desde un unico origen y las integraciones de correo se ejecutan en backend.", validScale: "Un despliegue web y API del mismo origen; revisar antes de incorporar CDN o integraciones embebidas.", validFrom: "2026-09-26", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("csp_violation_rate", "Violaciones de CSP observadas"), metric("revoked_session_attempt_rate", "Intentos con sesiones revocadas", "audit_log")],
    implementation: ["vercel.json", "apps/api/src/application/use-cases/auth.use-cases.ts"], tests: ["apps/api/src/interfaces/http/authController.test.ts", "apps/api/src/application/use-cases/security-regressions.test.ts"],
  },
  {
    id: "HOG-PRJ-003", description: "Una obra solo comienza con fechas coherentes, hitos dentro del periodo y al menos un profesional asignado.", origin: "business", owner: "operaciones",
    assumption: "Una planificacion cronológicamente válida evita iniciar obras sin responsable ni referencia de avance.", validScale: "Obras gestionadas por asignaciones e hitos individuales.", validFrom: "2026-10-10", validUntil: null, nextReview: "2027-01-10",
    metrics: [metric("project_start_denial_rate", "Inicios bloqueados por planificacion incompleta", "audit_log")],
    implementation: ["packages/domain/src/workflows.ts", "apps/api/src/application/use-cases/project.use-cases.ts"], tests: ["packages/domain/src/workflows.test.ts", "apps/api/src/application/use-cases/project-professionals.use-cases.test.ts"],
  },
  {
    id: "HOG-COM-003", description: "Cada solicitud guardada genera un acuse duradero e idempotente sin depender del navegador.", origin: "business", owner: "comercial",
    assumption: "El correo confirma la recepcion, pero la solicitud guardada sigue siendo la fuente de verdad.", validScale: "Volumen moderado cubierto por outbox y reintentos diarios.", validFrom: "2026-09-26", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("lead_confirmation_delivery_rate", "Acuses entregados frente a solicitudes", "database"), metric("lead_confirmation_retry_rate", "Reintentos de acuse", "database")],
    implementation: ["apps/api/database/notification-outbox.sql", "apps/api/src/application/notifications/client-notifications.ts"], tests: ["apps/api/src/application/notifications/client-notifications.test.ts", "apps/api/src/application/use-cases/solicitud.use-cases.test.ts"],
  },
  {
    id: "HOG-FIN-003", description: "El control económico interno calcula contrato, cobros, costes, pagos y saldos en céntimos enteros sin permitir editar los totales derivados.", origin: "business", owner: "administracion",
    assumption: "Una entidad opera inicialmente en euros y cada importe confirmado puede reconstruirse desde documentos, movimientos y asignaciones explícitas.", validScale: "Una entidad y una moneda; revisar antes de incorporar sociedades, divisas o consolidación contable.", validFrom: "2026-12-11", validUntil: null, nextReview: "2027-03-11",
    metrics: [metric("project_financial_balance_mismatch_rate", "Descuadres entre eventos y saldos derivados", "database"), metric("unsafe_money_rejection_rate", "Importes rechazados por precisión o rango")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance.sql", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts", "apps/api/src/interfaces/http/projectFinanceController.ts", "apps/web/src/features/finance/components/FinanceDashboard.tsx", "apps/web/src/features/finance/components/FinanceForms.tsx"], tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/api/src/interfaces/http/projectFinanceController.test.ts", "apps/web/src/features/finance/api/finance.api.test.ts", "apps/web/src/features/finance/finance-form.test.ts"],
  },
  {
    id: "HOG-FIN-004", description: "Los documentos contabilizados y movimientos confirmados son inmutables salvo reversión, cada conciliación asigna importes explícitos sin reparto proporcional automático y el flujo ordinario admite cobros de clientes o pagos a no clientes.", origin: "legal_fiscal", owner: "administracion", status: "draft",
    blockedReason: "Pendiente de validación por el gestor antes de considerar definitivo su tratamiento fiscal y contable.",
    assumption: "Separar documento, movimiento de caja y conciliación evita confundir factura, cobro y pago; las devoluciones requieren documentos y un flujo específico antes de habilitar direcciones de caja excepcionales.", validScale: "Control económico interno por obra sin devoluciones; la emisión fiscal y los modelos tributarios permanecen fuera del alcance hasta validación profesional.", validFrom: "2026-12-11", validUntil: null, nextReview: "2027-03-11", externalValidation: "gestor",
    metrics: [metric("financial_reversal_rate", "Movimientos y documentos revertidos", "database"), metric("cash_unallocated_amount", "Importe confirmado pendiente de conciliación", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance.sql", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts", "apps/api/src/interfaces/http/projectFinanceController.ts", "apps/web/src/features/finance/components/FinanceDashboard.tsx", "apps/web/src/features/finance/components/FinanceForms.tsx"], tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/api/src/interfaces/http/projectFinanceController.test.ts", "apps/web/src/features/finance/api/finance.api.test.ts", "apps/web/src/features/finance/finance-form.test.ts"],
  },
  {
    id: "HOG-FIN-005", description: "La previsión operativa separa versiones del presupuesto de costes, compromisos aprobados y costes contabilizados; cada partida conserva cantidad, unidad, precio unitario, IVA vigente y fechas previstas, y el margen solo usa la línea base vigente sin IVA.", origin: "legal_fiscal", owner: "administracion", status: "draft",
    blockedReason: "Pendiente de validación por el gestor antes de considerar definitivo el cálculo de margen sin IVA.",
    assumption: "El desglose permite auditar mediciones y previsiones sin reinterpretar históricos, que permanecen como una unidad global; comparar bases sin IVA evita mezclar flujo tributario con margen operativo, pero la deducibilidad y clasificación fiscal definitivas deben validarse por el gestor.", validScale: "Control interno de una entidad en euros; no incluye costes de estructura, impuestos directos, financiación ni consolidación.", validFrom: "2026-12-12", validUntil: null, nextReview: "2027-03-12", reviewedAt: "2026-12-23", externalValidation: "gestor",
    metrics: [metric("approved_cost_budget_coverage", "Obras activas con presupuesto de costes aprobado", "database"), metric("cost_commitment_variance", "Diferencia entre presupuesto, compromisos y coste contabilizado", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance.sql", "apps/api/database/project-finance-cost-plan-details.sql", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts", "apps/api/src/interfaces/http/projectFinanceController.ts", "apps/web/src/features/finance/components/FinanceDashboard.tsx", "apps/web/src/features/finance/components/CostPlanForms.tsx"], tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/api/src/interfaces/http/projectFinanceController.test.ts", "apps/web/src/features/finance/api/finance.api.test.ts", "apps/web/src/features/finance/finance-form.test.ts"],
  },
  {
    id: "HOG-FIN-008", description: "La caja real de cada obra incorpora los importes conciliados con sus documentos; la previsión suma derechos de cobro pendientes y resta obligaciones de pago pendientes sin alterar el saldo real de la obra.", origin: "legal_fiscal", owner: "administracion", status: "draft",
    blockedReason: "La previsión es control interno. Queda pendiente su validación por el gestor para uso contable.",
    assumption: "Un presupuesto aceptado genera una expectativa de cobro, pero no dinero disponible hasta que exista un movimiento confirmado y conciliado.", validScale: "Una entidad en euros. El calendario de vencimientos se rige por HOG-FIN-017.", validFrom: "2026-12-13", validUntil: null, nextReview: "2027-03-13", reviewedAt: "2026-12-26", externalValidation: "gestor",
    metrics: [metric("cash_forecast_contract_gap", "Contrato aceptado sin derecho de cobro asociado", "database"), metric("cash_forecast_variance", "Diferencia entre caja proyectada y caja realizada")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/web/src/features/finance/components/FinanceDashboard.tsx"], tests: ["packages/domain/src/project-finance.test.ts"],
  },
  {
    id: "HOG-FIN-009", description: "Una reducción de alcance aprobada genera un crédito positivo a favor del cliente, reduce el contrato vigente y conserva inmutables el presupuesto firmado y los documentos anteriores.", origin: "legal_fiscal", owner: "administracion", status: "draft",
    blockedReason: "El gestor debe validar el momento de emisión, la numeración y el tratamiento fiscal de la factura rectificativa antes de automatizar su emisión.",
    assumption: "Representar la reducción como crédito y la eventual devolución como salida de caja evita importes negativos ambiguos y mantiene una trazabilidad completa.", validScale: "Control interno de una entidad en euros; solo retirada completa de partidas contractuales pendientes y sin emisión automática de facturas rectificativas.", validFrom: "2026-12-13", validUntil: null, nextReview: "2027-01-13", reviewedAt: "2026-12-13", externalValidation: "gestor",
    metrics: [metric("approved_scope_reduction_count", "Reducciones de alcance aprobadas", "database"), metric("unsettled_customer_credit_amount", "Crédito a favor de clientes pendiente de compensar o devolver", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "packages/domain/src/financial.ts", "apps/api/database/project-finance-client-credits.sql", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts"], tests: ["packages/domain/src/project-finance.test.ts", "packages/domain/src/financial.test.ts", "apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts"],
  },
  {
    id: "HOG-FIN-010", description: "Los contratos históricos solo se incorporan al control económico mediante una orden administrativa explícita, idempotente y reconstruida desde versiones firmadas verificables; nunca generan caja por sí mismos y un desfase pendiente no bloquea la consulta económica.", origin: "security", owner: "administracion", reviewedAt: "2026-12-13",
    assumption: "Las obras anteriores al módulo financiero conservan su presupuesto firmado y sus cambios aprobados como fuente contractual verificable; durante la regularización puede existir temporalmente un crédito registrado antes que su ingreso contractual.", validScale: "Obras activas con una versión firmada verificable y sin saldos iniciales manuales conflictivos; la lectura degradada solo limita reducciones al ingreso registrado, conserva créditos y caja, y los conflictos requieren revisión individual.", validFrom: "2026-12-13", validUntil: null, nextReview: "2027-01-13",
    metrics: [metric("historical_contract_gap", "Obras activas con documentos contractuales pendientes", "database"), metric("historical_summary_degraded_read_count", "Consultas económicas con reducciones aún no cubiertas por el contrato registrado"), metric("contract_regularization_conflict_rate", "Regularizaciones bloqueadas por firma, importes o saldos manuales", "audit_log")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/src/application/use-cases/estimate-signature.ts", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/api/src/interfaces/http/projectFinanceController.ts", "apps/web/src/features/finance/components/FinanceDashboard.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/interfaces/http/projectFinanceController.test.ts", "apps/web/src/features/finance/api/finance.api.test.ts"],
  },
  {
    id: "HOG-FIN-011", description: "Ofertas, pedidos, facturas de proveedor y justificantes reutilizan archivos privados existentes mediante vínculos financieros auditables; solo administración puede vincularlos y un archivo que entra en el histórico económico no se elimina.", origin: "security", owner: "administracion", reviewedAt: "2026-12-23",
    assumption: "Mantener un único objeto privado por documento evita copias divergentes y exigir clasificación reservada impide que clientes o profesionales accedan a evidencia económica interna.", validScale: "Documentación interna por obra vinculada a compromisos y obligaciones; no incluye facturación fiscal emitida ni justificantes de movimientos repartidos entre varias obras.", validFrom: "2026-12-23", validUntil: null, nextReview: "2027-03-23",
    metrics: [metric("financial_attachment_link_count", "Archivos privados vinculados al control económico", "database"), metric("financial_attachment_denial_rate", "Vínculos rechazados por permisos, clasificación u obra", "audit_log")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance-attachments.sql", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts", "apps/api/src/application/use-cases/file.use-cases.ts", "apps/api/src/interfaces/http/projectFinanceController.ts"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/api/src/interfaces/http/projectFinanceController.test.ts", "apps/api/src/application/use-cases/security-regressions.test.ts", "apps/web/src/features/finance/api/finance.api.test.ts"],
  },
  {
    id: "HOG-FIN-012", description: "Administración revisa los justificantes privados de cada obra. El OCR de fotos se ejecuta en el navegador y el envío opcional a OpenAI exige confirmación por archivo. El gasto se registra con su original tras confirmar el desglose; el pago se registra y concilia aparte.", origin: "security", owner: "administracion", status: "draft", reviewedAt: "2026-12-26",
    blockedReason: "Flujo de control interno implementado; su validación contable y fiscal sigue pendiente del gestor.",
    assumption: "El justificante original es la fuente documental. Los valores propuestos se revisan y los conceptos deben sumar la base y el IVA en céntimos antes de registrar el gasto.", validScale: "Justificantes en EUR asignados a una obra, con revisión individual.", validFrom: "2026-12-23", validUntil: null, nextReview: "2027-03-23",
    metrics: [metric("expense_capture_duplicate_rate", "Capturas duplicadas bloqueadas", "database"), metric("expense_capture_correction_rate", "Propuestas automáticas corregidas por administración")], externalValidation: "gestor",
    implementation: ["packages/domain/src/expense-capture.ts", "apps/api/src/application/use-cases/expense-capture.use-cases.ts", "apps/api/src/infrastructure/database/postgresExpenseCaptureStore.ts", "apps/web/src/features/finance/expense-ocr.ts"], tests: ["packages/domain/src/expense-capture.test.ts", "apps/api/src/application/use-cases/expense-capture.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/src/features/finance/expense-ocr-text.test.ts"],
  },
  {
    id: "HOG-FIN-013", description: "Administración reutiliza categorías entre el plan de costes y el desglose de justificantes. El directorio ofrece categorías compatibles de justificantes revisados o confirmados, compromisos aprobados y presupuestos de costes aprobados vigentes. Los nombres equivalentes por mayúsculas y espacios se reutilizan.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "Los conceptos de compra usan una clasificación de costes interna independiente del catálogo de partidas de venta.", validScale: "Un repertorio común de categorías de gasto para las obras de Hogaria.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-23",
    metrics: [metric("expense_custom_category_count", "Categorías personalizadas presentes en desgloses revisados o confirmados", "database")],
    implementation: ["packages/domain/src/expense-capture.ts", "apps/api/src/application/use-cases/expense-capture.use-cases.ts", "apps/api/src/infrastructure/database/postgresExpenseCaptureStore.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts", "apps/web/src/features/finance/components/ExpenseCapturePanel.tsx", "apps/web/src/features/finance/components/CostPlanForms.tsx"],
    tests: ["packages/domain/src/expense-capture.test.ts", "apps/api/src/application/use-cases/expense-capture.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts"],
  },
  {
    id: "HOG-FIN-014", description: "Administración compara por obra y categoría el presupuesto de costes aprobado vigente, los compromisos aprobados y los costes contabilizados, en euros sin IVA. La desviación se calcula para categorías presupuestadas.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "Los compromisos pueden solaparse con el coste contabilizado. La base se atribuye según el desglose revisado o la categoría única del justificante. Si falta un desglose válido y hay varias categorías, se presenta como no asignable.",
    validScale: "Control interno de una obra en EUR. Tratamiento contable a validar por gestor.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("cost_comparison_unclassified_cents", "Coste contabilizado sin categoría asignable", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "packages/domain/src/expense-capture.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts", "apps/web/src/features/finance/components/CostComparisonPanel.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts"],
  },
  {
    id: "HOG-FIN-015", description: "Administración puede registrar el IVA documental por concepto. Si se aporta el desglose, todos los conceptos deben incluirlo y sus importes deben conciliar con la base y el IVA totales antes de confirmar el gasto.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "El IVA por concepto se introduce consultando el original. La base se obtiene al restarlo del importe con IVA. El histórico sin desglose conserva su base documental.",
    validScale: "Justificantes en EUR con importes en céntimos. Tratamiento contable a validar por gestor.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("expense_tax_breakdown_coverage", "Justificantes confirmados con IVA por concepto conciliado", "database")],
    implementation: ["packages/domain/src/expense-capture.ts", "apps/api/src/application/use-cases/expense-capture.use-cases.ts", "apps/web/src/features/finance/components/ExpenseCapturePanel.tsx"],
    tests: ["packages/domain/src/expense-capture.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts"],
  },
  {
    id: "HOG-FIN-016", description: "La comparativa de costes señala las categorías cuyo coste contabilizado sin IVA supera el presupuesto aprobado. Distingue gastos sin partida aprobada y gastos sin categoría asignable.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "El coste registrado se compara en céntimos con el presupuesto vigente. La señal de gasto sin partida requiere un presupuesto de obra aprobado. Las señales se recalculan al consultar la comparativa.",
    validScale: "Presupuestos internos de obra en EUR.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26",
    metrics: [metric("cost_categories_over_budget", "Categorías con coste contabilizado superior al presupuesto aprobado", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/web/src/features/finance/components/CostComparisonPanel.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-017", description: "Administración puede registrar, corregir o retirar la fecha acordada del saldo de un documento contabilizado. Cada cambio añade una revisión al historial. La previsión ordena por fecha los cobros y pagos con saldo pendiente.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "Cada documento tiene como máximo un vencimiento vigente. La fecha es explícita, se compara con el día civil de Madrid y sirve para planificación interna.",
    validScale: "Documentos contabilizados en EUR, con o sin fecha registrada. Validación contable por gestor pendiente.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("cash_forecast_undated_documents", "Documentos pendientes sin fecha de vencimiento", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance-due-dates.sql", "apps/web/src/features/finance/components/FinanceDashboard.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-018", description: "Administración puede completar el desglose de un justificante confirmado mediante una revisión con motivo y consultar el original y todos los desgloses registrados. La comparativa utiliza el último desglose válido conciliado con los totales originales.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "La clasificación distribuye la base contabilizada entre categorías y conserva el documento, sus importes y sus conciliaciones.",
    validScale: "Justificantes de obras activas con obligación contabilizada en EUR.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("expense_reclassification_count", "Revisiones de clasificación de justificantes confirmados", "database")],
    implementation: ["packages/domain/src/expense-capture.ts", "apps/api/database/project-finance-expense-reclassifications.sql", "apps/api/src/application/use-cases/expense-capture.use-cases.ts", "apps/web/src/features/finance/components/ExpenseClassificationHistory.tsx"],
    tests: ["apps/api/src/application/use-cases/expense-capture.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-019", description: "Administración puede registrar un pago ya realizado, total o parcial, sobre el saldo de un documento de pago contabilizado en una obra activa. El movimiento confirmado y su conciliación se registran juntos.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "El medio y la fecha describen un pago realizado y la fecha se valida con el día civil de Madrid. La anotación es de tesorería interna.",
    validScale: "Pagos en EUR hasta el saldo pendiente. Validación contable por gestor pendiente.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("document_payment_count", "Pagos registrados desde documentos", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/web/src/features/finance/components/DocumentPaymentModal.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-020", description: "Caja real de la empresa muestra los cobros y pagos confirmados y su diferencia. Los nuevos movimientos se registran y confirman con fecha de realización igual o anterior a la fecha civil actual en Madrid.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "El saldo global representa el neto de los movimientos registrados en Hogaria. La conciliación determina su imputación a cada obra.",
    validScale: "Tesorería interna en EUR. Validación contable por gestor pendiente.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("company_cash_net", "Saldo neto de los movimientos confirmados de la empresa", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/src/infrastructure/database/postgresProjectFinanceStore.ts", "apps/web/src/features/finance/components/FinanceDashboard.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-021", description: "Administración registra una apertura de caja física y asigna o retira movimientos confirmados en efectivo desde su fecha de apertura. El saldo suma las entradas asignadas y resta las salidas asignadas.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "El importe de apertura corresponde al efectivo contado al inicio de la fecha elegida. Las asignaciones conservan historial; un movimiento revertido deja de computar.",
    validScale: "Una caja física de empresa en EUR. Validación contable por gestor pendiente.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("cash_box_unassigned_count", "Movimientos elegibles pendientes de asignar a caja", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance-cash-box.sql", "apps/web/src/features/finance/components/CashBoxPanel.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-022", description: "Administración registra cuentas bancarias con saldo de apertura según extracto. Cada movimiento bancario confirmado puede asignarse a una cuenta o quedar sin asignar. Los cambios conservan su historial.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "El saldo de apertura corresponde al inicio del día y admite descubierto. Cada saldo incorpora los movimientos asignados desde esa fecha. Las reversiones se excluyen del saldo.",
    validScale: "Varias cuentas en EUR de la misma empresa. Validación contable por gestor pendiente.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("bank_account_recorded_balance", "Saldo registrado por cuenta bancaria", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance-bank-accounts.sql", "apps/web/src/features/finance/components/BankAccountsPanel.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-023", description: "Administración registra traspasos ya realizados entre dos cuentas propias o entre banco y caja. Cada traspaso afecta a ambos saldos por el mismo importe y queda fuera de los cobros y pagos globales. La reversión conserva el original y el motivo.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "Ambas cuentas existen en Hogaria y el movimiento corresponde a una única fecha, desde la apertura de las dos cuentas. Las comisiones se registran como gastos independientes.",
    validScale: "Tesorería interna en EUR. Validación contable por gestor pendiente.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("treasury_transfers_registered", "Traspasos internos registrados", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance-treasury-transfers.sql", "apps/web/src/features/finance/components/TreasuryTransfersPanel.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-024", description: "Administración compara el saldo registrado en una cuenta o caja con el saldo bancario o el efectivo contado. Conserva ambos importes, la diferencia y el autor en el historial. Si existe diferencia, añade una nota de seguimiento.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "La comprobación compara los saldos actuales al guardar y sirve de control interno. Las diferencias se investigan sin generar movimientos ni ajustes de saldo por la comprobación.",
    validScale: "Tesorería interna en EUR. Validación contable por gestor pendiente.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("treasury_balance_checks_with_difference", "Comprobaciones de saldo con diferencia", "database")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/database/project-finance-treasury-checks.sql", "apps/web/src/features/finance/components/TreasuryBalanceChecksPanel.tsx"],
    tests: ["packages/domain/src/project-finance.test.ts", "apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts"],
  },
  {
    id: "HOG-FIN-025", description: "Administración puede editar una previsión de costes en borrador de una obra activa. La edición conserva la identidad y sus archivos vinculados. Si la partida pertenece a un presupuesto, su versión debe seguir en borrador.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "Cada cambio comprueba la revisión vigente de la partida. La edición de una partida presupuestaria incrementa también la revisión de la versión para impedir la aprobación de datos desactualizados.",
    validScale: "Presupuestos internos y compromisos de obra en EUR. Validación contable por gestor pendiente.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26", externalValidation: "gestor",
    metrics: [metric("cost_plan_draft_edit_conflicts", "Conflictos de revisión al editar borradores de costes")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/src/application/use-cases/project-finance.use-cases.ts", "apps/web/src/features/finance/components/CostPlanForms.tsx"],
    tests: ["apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-FIN-026", description: "Administración puede corregir el nombre de una contraparte activa y reclasificar registros externos entre Proveedor, Profesional y Otro. Una contraparte profesional puede registrarse sin cuenta o con una cuenta profesional existente.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "Los tres tipos externos comparten las reglas de gastos y pagos. Cliente requiere una cuenta de cliente. La edición conserva la identidad y los vínculos, y comprueba la revisión vigente.",
    validScale: "Contrapartes del control económico.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26",
    metrics: [metric("financial_party_updates", "Ediciones de contrapartes", "audit_log")],
    implementation: ["packages/domain/src/project-finance.ts", "apps/api/src/application/use-cases/project-finance.use-cases.ts"],
    tests: ["apps/api/src/application/use-cases/project-finance.use-cases.test.ts", "apps/api/src/infrastructure/database/project-finance.migration.test.ts", "apps/web/e2e/finance.browser.ts"],
  },
  {
    id: "HOG-PRO-001", description: "Administración puede registrar una ficha con nombre y oficio y asignarla a una obra activa. Sus datos de contacto son opcionales y la asignación contribuye a la planificación de la obra.", origin: "business", owner: "administracion", reviewedAt: "2026-12-26",
    assumption: "Una ficha operativa sin cuenta carece de credenciales y permisos de acceso. La ficha y sus asignaciones se muestran a administración. El alta reutiliza los oficios por nombre normalizado y admite oficios nuevos.",
    validScale: "Directorio interno y equipo de obra.", validFrom: "2026-12-26", validUntil: null, nextReview: "2027-03-26",
    metrics: [metric("professional_profiles_without_access", "Fichas profesionales sin acceso", "database")],
    implementation: ["packages/domain/src/workflows.ts", "apps/api/database/professional-profiles.sql", "apps/api/src/application/use-cases/professional-profile.use-cases.ts"],
    tests: ["apps/api/src/application/use-cases/project-professionals.use-cases.test.ts", "apps/web/e2e/professionals.browser.ts"],
  },
  {
    id: "HOG-BIL-001", description: "Facturas y cobros usarán estados explícitos y solo transiciones autorizadas cuando se active el módulo.", origin: "legal_fiscal", owner: "administracion", status: "draft",
    blockedReason: "El control económico interno ya persiste obligaciones, movimientos y conciliaciones, pero la emisión de facturas fiscales sigue fuera de alcance hasta la validación del gestor.",
    assumption: "La tesorería interna se mantiene separada de la emisión fiscal de facturas.", validScale: "Una entidad fiscal y pagos en euros; pendiente de validar por gestor antes de activar la facturación fiscal.", validFrom: "2026-09-26", validUntil: null, nextReview: "2027-03-12", externalValidation: "gestor",
    metrics: [metric("invoice_transition_denial_rate", "Transiciones de factura rechazadas"), metric("payment_reconciliation_exception_rate", "Excepciones de conciliacion")],
    implementation: ["packages/domain/src/billing.ts"], tests: ["packages/domain/src/billing.test.ts"],
  },
  {
    id: "HOG-GOV-MET-001", description: "Ninguna regla se declara efectiva sin una metrica con fuente identificada o un pendiente explicito.", origin: "technical", owner: "direccion",
    assumption: "El catalogo distingue evidencia disponible de instrumentacion pendiente.", validScale: "Todo el catalogo de reglas de Hogaria.", validFrom: "2026-09-26", validUntil: null, nextReview: "2026-12-20",
    metrics: [metric("unowned_metric_count", "Metricas sin fuente instrumentada")],
    implementation: ["packages/domain/src/rules/index.ts"], tests: ["packages/domain/src/rules/rules.test.ts"],
  },
  {
    id: "HOG-RET-002", description: "Administración solo elimina definitivamente borradores inéditos; anular una propuesta o archivar una obra exige un motivo visible para el cliente y conserva todo el histórico.", origin: "business", owner: "administracion",
    assumption: "La trazabilidad contractual, fiscal, documental y laboral prevalece sobre retirar un registro; el motivo explica el cierre al cliente sin exponer notas internas.", validScale: "Todo presupuesto y obra, con conservación de versiones, firmas, motivos, equipo asignado, documentos, órdenes y jornadas.", validFrom: "2026-10-12", validUntil: null, nextReview: "2027-01-13",
    metrics: [metric("draft_delete_count", "Borradores inéditos eliminados", "audit_log"), metric("administrative_cancellation_count", "Propuestas anuladas y obras archivadas", "audit_log"), metric("archived_project_mutation_denial_rate", "Mutaciones bloqueadas sobre obras archivadas", "not_instrumented")],
    implementation: ["packages/domain/src/workflows.ts", "apps/api/src/application/use-cases/sales.use-cases.ts", "apps/api/src/application/use-cases/project.use-cases.ts", "apps/api/src/application/use-cases/file.use-cases.ts", "apps/api/src/application/use-cases/work-tracking.use-cases.ts", "apps/api/database/project-retention-hardening.sql"], tests: ["apps/api/src/application/use-cases/sales.use-cases.test.ts", "apps/api/src/application/use-cases/project-professionals.use-cases.test.ts", "apps/api/src/application/use-cases/security-regressions.test.ts", "apps/api/src/application/use-cases/work-tracking.use-cases.test.ts", "apps/api/src/infrastructure/database/audit-transactions.test.ts"],
  },
] as const satisfies readonly RuleDefinition[];

export const BUSINESS_RULES: readonly BusinessRuleMetadata[] = RULE_DEFINITIONS.map((definition) => {
  const rule: RuleDefinition = definition;
  return {
    status: "effective",
    validationStatus: rule.externalValidation ? "pending" : "not_required",
    reviewedAt: BUSINESS_RULES_REVIEWED_AT,
    ...rule,
  };
});
