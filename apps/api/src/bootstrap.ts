/**
 * API composition root.
 *
 * This is where concrete implementations meet interfaces.
 * To add a new dependency: wire it up here, pass it to the use-case constructor.
 *
 * To swap an implementation (e.g. memory → Postgres): change ONE line here.
 */

import { ProfessionalProfileUseCases } from "./application/use-cases/professional-profile.use-cases.js";
import { MemoryProfessionalProfileStore, PostgresProfessionalProfileStore } from "./infrastructure/database/professionalProfileStore.js";
import {
  InMemoryUserRepository, InMemoryProjectRepository, InMemoryCatalogRepository, InMemoryOpportunityRepository, InMemoryEstimateRepository, InMemoryChangeOrderRepository,
  InMemoryAuditRepository,
} from "./infrastructure/database/inMemoryRepositories.js";
import { BcryptPasswordHasher } from "./infrastructure/database/passwordHasher.js";
import bcrypt from "bcryptjs";
import {
  HMACKeyProvider, WebCryptoTokenService, WebCryptoSignatureService,
  generateTempPassword,
} from "./infrastructure/crypto/crypto.service.js";
import { InMemoryEventEmitter } from "./infrastructure/events/inMemoryEventEmitter.js";
import { AuditSubscriber }       from "./infrastructure/audit/audit.subscriber.js";

import { LoginUseCase } from "./application/use-cases/auth.use-cases.js";
import {
  CreateUserUseCase, UpdateUserUseCase, DeleteUserUseCase, ListUsersUseCase,
} from "./application/use-cases/user.use-cases.js";
import {
  ArchiveProjectUseCase, AssignProjectProfessionalUseCase, GetProjectUseCase, ListProjectsUseCase, SynchronizeProjectMilestonesUseCase, UnassignProjectProfessionalUseCase, UpdateProjectUseCase,
} from "./application/use-cases/project.use-cases.js";
import { QueryAuditLogUseCase } from "./application/use-cases/audit.use-cases.js";
import {
  ListSolicitudesUseCase, SubmitSolicitudUseCase, UpdateSolicitudStatusUseCase,
  InMemoryCooldownGate, ISolicitudRepository, Solicitud,
} from "./application/use-cases/solicitud.use-cases.js";
import {
  DownloadFileUseCase, UploadFileUseCase, DeleteFileUseCase, ListFilesUseCase,
  IFileRepository, ProjectFile,
} from "./application/use-cases/file.use-cases.js";
import { VercelBlobFileStorage } from "./infrastructure/storage/vercelBlobFileStorage.js";
import { ExpenseUploadUseCases } from "./application/use-cases/expense-upload.use-cases.js";
import { ChangeOrderUseCases, EstimateUseCases, OpportunityUseCases } from "./application/use-cases/sales.use-cases.js";
import { CatalogUseCases } from "./application/use-cases/catalog.use-cases.js";
import { WorkTrackingUseCases } from "./application/use-cases/work-tracking.use-cases.js";
import { EstimateDocumentUseCases } from "./application/use-cases/estimate-document.use-cases.js";
import { PdfEstimateRenderer } from "./infrastructure/documents/estimatePdf.js";
import { ClientNotifications } from "./application/notifications/client-notifications.js";
import { PostgresNoticeStore, MemoryNoticeStore } from "./infrastructure/database/clientNoticeStore.js";
import { ResendClientNotifications } from "./infrastructure/email/resendClientNotifications.js";
import { UserNotifications } from "./application/notifications/user-notifications.js";
import { MemoryUserNotificationStore, PostgresUserNotificationStore } from "./infrastructure/database/userNotificationStore.js";
import { ResendUserNotifications } from "./infrastructure/email/resendUserNotifications.js";
import { MemoryWorkStore } from "./infrastructure/database/memoryWorkStore.js";
import { PostgresWorkStore } from "./infrastructure/database/postgresWorkStore.js";
import { AccountActivationUseCases, configureActivationPasswordHasher, IActivationTokenRepository } from "./application/use-cases/account-activation.use-cases.js";
import { InMemoryActivationTokenRepository, PostgresActivationTokenRepository } from "./infrastructure/database/activationTokenRepositories.js";
import { ResendTransactionalEmail } from "./infrastructure/email/resendTransactionalEmail.js";
import { createAccountAccessCipher } from "../scripts/account-access-cipher.mjs";
import { NotFoundError } from "@reformapro/domain/errors";
import { Email } from "@reformapro/domain/value-objects";
import { IAuditRepository, ICatalogRepository, IChangeOrderRepository, IEstimateRepository, IOpportunityRepository, IProjectRepository, IUserRepository } from "@reformapro/domain/repositories";
import { PostgresAuditRepository, PostgresCatalogRepository, PostgresChangeOrderRepository, PostgresEstimateRepository, PostgresFileRepository, PostgresOpportunityRepository, PostgresProjectRepository, PostgresSolicitudRepository, PostgresUserRepository } from "./infrastructure/database/postgresRepositories.js";
import { PostgresProfessionalDocumentRepository } from "./infrastructure/database/postgresRepositories.js";
import { ProfessionalDocumentUseCases, type IProfessionalDocumentRepository, type ProfessionalDocument } from "./application/use-cases/professional-document.use-cases.js";
import { RetryPendingDeletionsUseCase } from "./application/use-cases/deletion-retry.use-cases.js";
import pg from "pg";
import { auditedPool } from "./infrastructure/audit/request-audit.js";
import { PostgresCooldownGate } from "./infrastructure/database/postgresCooldownGate.js";
import { PostgresCommercialTransaction } from "./infrastructure/database/postgresCommercialTransaction.js";
import { InMemoryBlobCleanupQueue, PostgresBlobCleanupQueue } from "./infrastructure/database/blobCleanupQueue.js";
import { ProjectFinanceUseCases } from "./application/use-cases/project-finance.use-cases.js";
import { MemoryProjectFinanceStore, PgProjectFinanceRepository, PostgresProjectFinanceStore } from "./infrastructure/database/postgresProjectFinanceStore.js";
import { postClientCredit, postClientReceivable } from "./application/use-cases/project-finance.use-cases.js";
import { randomUUID } from "node:crypto";
import { ExpenseCaptureUseCases } from "./application/use-cases/expense-capture.use-cases.js";
import { OpenAiExpenseAnalyzer } from "./infrastructure/documents/openAiExpenseAnalyzer.js";
import { MemoryExpenseCaptureStore, PostgresExpenseCaptureStore } from "./infrastructure/database/postgresExpenseCaptureStore.js";

// ─────────────────────────────────────────────────────────────
// Tiny in-memory implementations for repos that don't have one yet
// ─────────────────────────────────────────────────────────────
class InMemorySolicitudRepository implements ISolicitudRepository {
  private readonly items: Solicitud[] = [];
  private nextId = 1;
  async save(s: Omit<Solicitud, "id" | "motivo">): Promise<{ id: number }> {
    const id = this.nextId++;
    this.items.push({ ...s, id, motivo: null });
    return { id };
  }
  async findAll(): Promise<Solicitud[]> { return [...this.items].sort((a, b) => b.fecha.getTime() - a.fecha.getTime()); }
  async findPage(query: { page: number; limit: number }) { const sorted = await this.findAll(); const start = (query.page - 1) * query.limit; return { items: sorted.slice(start, start + query.limit), total: sorted.length, page: query.page, limit: query.limit, pages: Math.max(1, Math.ceil(sorted.length / query.limit)) }; }
  async findById(id: number): Promise<Solicitud | null> { return this.items.find(item => item.id === id) ?? null; }
  async update(id: number, changes: Pick<Solicitud, "estado" | "motivo">): Promise<Solicitud> {
    const index = this.items.findIndex(item => item.id === id);
    if (index === -1) throw new NotFoundError("Solicitud");
    const next = { ...this.items[index]!, ...changes };
    this.items[index] = next;
    return next;
  }
}

class InMemoryFileRepository implements IFileRepository {
  constructor(private readonly hasExpenseCapture: (id: number) => Promise<boolean>) {}
  private readonly files: ProjectFile[] = [];
  private nextId = 1;
  async save(f: Omit<ProjectFile, "id">): Promise<ProjectFile> {
    const file = { ...f, id: this.nextId++ };
    this.files.push(file);
    return file;
  }
  async findById(id: number): Promise<ProjectFile | null> {
    return this.files.find(f => f.id === id) ?? null;
  }
  async findByProject(projectId: number): Promise<ProjectFile[]> {
    return this.files.filter(f => f.projectId === projectId);
  }
  async findByStorageKey(storageKey: string): Promise<ProjectFile | null> { return this.files.find(file => file.storageKey === storageKey) ?? null; }
  async saveDirectExpense(input: Omit<ProjectFile, "id">) {
    const existing = this.files.find(file => file.storageKey === input.storageKey);
    if (existing?.deleting) throw new NotFoundError("Archivo");
    return existing ? { file: existing, created: false } : { file: await this.save(input), created: true };
  }
  async findDeleting(limit: number): Promise<ProjectFile[]> { return this.files.filter(file => file.deleting).slice(0, limit); }
  async isFinanciallyLinked(id: number): Promise<boolean> { return this.hasExpenseCapture(id); }
  async markDeleting(id: number): Promise<void> {
    const file = this.files.find(f => f.id === id);
    if (!file) throw new NotFoundError("Archivo");
    file.deleting = true;
  }
  async delete(id: number): Promise<void> {
    const idx = this.files.findIndex(f => f.id === id);
    if (idx === -1) throw new NotFoundError("Archivo");
    this.files.splice(idx, 1);
  }
}

class InMemoryProfessionalDocumentRepository implements IProfessionalDocumentRepository {
  private documents: ProfessionalDocument[] = [];
  private nextId = 1;
  async save(document: Omit<ProfessionalDocument, "id">) { const saved = { ...document, id: this.nextId++ }; this.documents.push(saved); return saved; }
  async findById(id: number) { return this.documents.find(document => document.id === id) ?? null; }
  async findByProfessional(professionalId: number) { return this.documents.filter(document => document.professionalId === professionalId); }
  async findByStorageKey(storageKey: string) { return this.documents.find(document => document.storageKey === storageKey) ?? null; }
  async findDeleting(limit: number) { return this.documents.filter(document => document.deleting).slice(0, limit); }
  async markDeleting(id: number) { const document = await this.findById(id); if (!document) throw new NotFoundError("Documento"); document.deleting = true; }
  async delete(id: number) { const index = this.documents.findIndex(document => document.id === id); if (index === -1) throw new NotFoundError("Documento"); this.documents.splice(index, 1); }
}

// ─────────────────────────────────────────────────────────────
// AppDependencies
// ─────────────────────────────────────────────────────────────
interface AppDependencies {
  users:        IUserRepository;
  tokens:       WebCryptoTokenService;
  useCases: {
    login:                     LoginUseCase;
    createUser:                CreateUserUseCase;
    updateUser:                UpdateUserUseCase;
    deleteUser:                DeleteUserUseCase;
    listUsers:                 ListUsersUseCase;
    updateProject:             UpdateProjectUseCase;
    synchronizeProjectMilestones: SynchronizeProjectMilestonesUseCase;
    listProjects:              ListProjectsUseCase;
    getProject:                GetProjectUseCase;
    assignProjectProfessional: AssignProjectProfessionalUseCase;
    unassignProjectProfessional: UnassignProjectProfessionalUseCase;
    archiveProject:             ArchiveProjectUseCase;
    queryAuditLog:             QueryAuditLogUseCase;
    submitSolicitud:           SubmitSolicitudUseCase;
    listSolicitudes:           ListSolicitudesUseCase;
    updateSolicitudStatus:     UpdateSolicitudStatusUseCase;
    uploadFile:                UploadFileUseCase;
    expenseUpload:            ExpenseUploadUseCases;
    deleteFile:                DeleteFileUseCase;
    listFiles:                 ListFilesUseCase;
    downloadFile:              DownloadFileUseCase;
    opportunities:             OpportunityUseCases;
    estimates:                 EstimateUseCases;
    changes:                   ChangeOrderUseCases;
    catalog:                   CatalogUseCases;
    activation:                AccountActivationUseCases;
    work:                      WorkTrackingUseCases;
    estimateDocuments:         EstimateDocumentUseCases;
    notifications:             ClientNotifications;
    userNotifications:         UserNotifications;
    professionalDocuments:     ProfessionalDocumentUseCases;
    professionalProfiles: ProfessionalProfileUseCases;
    retryPendingDeletions:     RetryPendingDeletionsUseCase;
    projectFinance:            ProjectFinanceUseCases;
    expenseCaptures:           ExpenseCaptureUseCases;
  };
}

export async function buildApp(): Promise<AppDependencies> {
  // ── Infrastructure ───────────────────────────────────────────
  const hasher = new BcryptPasswordHasher(bcrypt, 12);
  const isProduction = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
  const databaseUrl = process.env.DATABASE_URL;
  const hmacSecret = process.env.HMAC_SECRET;
  const signatureSecret = process.env.SIGNATURE_HMAC_SECRET;
  const legacyV2SignatureSecret = process.env.SIGNATURE_HMAC_LEGACY_V2_SECRET;
  const legacyV2UsesSessionKey = process.env.SIGNATURE_HMAC_LEGACY_V2_USE_SESSION_KEY === "true";
  const signatureKeyId = process.env.SIGNATURE_HMAC_KEY_ID ?? "development";
  if (isProduction && !databaseUrl) throw new Error("DATABASE_URL es obligatoria en producción");
  if (isProduction && (!hmacSecret || hmacSecret.length < 32)) throw new Error("HMAC_SECRET debe tener al menos 32 caracteres en producción");

  if (isProduction && (!signatureSecret || signatureSecret.length < 32)) throw new Error("SIGNATURE_HMAC_SECRET must have at least 32 characters in production");
  if (isProduction && !process.env.SIGNATURE_HMAC_KEY_ID) throw new Error("SIGNATURE_HMAC_KEY_ID is required in production");
  if (isProduction && signatureSecret === hmacSecret) throw new Error("SIGNATURE_HMAC_SECRET must be different from HMAC_SECRET");
  if (isProduction && legacyV2SignatureSecret === hmacSecret) throw new Error("SIGNATURE_HMAC_LEGACY_V2_SECRET must be different from HMAC_SECRET");
  if (legacyV2SignatureSecret && legacyV2SignatureSecret.length < 32) throw new Error("SIGNATURE_HMAC_LEGACY_V2_SECRET must have at least 32 characters");
  if (isProduction && process.env.CRON_SECRET && process.env.CRON_SECRET === process.env.NOTIFICATION_RETRY_SECRET) throw new Error("CRON_SECRET and NOTIFICATION_RETRY_SECRET must be different");
  if (isProduction && process.env.CRON_SECRET && process.env.CRON_SECRET.length < 32) throw new Error("CRON_SECRET must have at least 32 characters");
  if (isProduction && process.env.NOTIFICATION_RETRY_SECRET && process.env.NOTIFICATION_RETRY_SECRET.length < 32) throw new Error("NOTIFICATION_RETRY_SECRET must have at least 32 characters");
  const hmacKeys  = new HMACKeyProvider(hmacSecret);
  const tokens    = new WebCryptoTokenService(hmacKeys);
  const previousSignatureKeys = new Map<string, HMACKeyProvider>();
  if (process.env.SIGNATURE_HMAC_PREVIOUS_KEYS) {
    const parsed = JSON.parse(process.env.SIGNATURE_HMAC_PREVIOUS_KEYS) as Record<string, unknown>;
    for (const [keyId, secret] of Object.entries(parsed)) {
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(keyId) || typeof secret !== "string" || secret.length < 32) throw new Error("SIGNATURE_HMAC_PREVIOUS_KEYS is invalid");
      previousSignatureKeys.set(keyId, new HMACKeyProvider(secret));
    }
  }
  const sigCrypto = new WebCryptoSignatureService(
    new HMACKeyProvider(signatureSecret),
    signatureKeyId,
    previousSignatureKeys,
    legacyV2SignatureSecret
      ? new HMACKeyProvider(legacyV2SignatureSecret)
      : legacyV2UsesSessionKey
        ? hmacKeys
        : undefined,
  );
  const events    = new InMemoryEventEmitter();
  const memoryCooldown = new InMemoryCooldownGate();

  const pool = databaseUrl ? auditedPool(new pg.Pool({
    connectionString: databaseUrl,
    max: 3,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 10_000,
    statement_timeout: 15_000,
  })) : null;
  const cooldown = pool ? new PostgresCooldownGate(pool) : memoryCooldown;
  const users: IUserRepository = pool ? new PostgresUserRepository(pool, hasher) : new InMemoryUserRepository(hasher);
  const projects: IProjectRepository = pool ? new PostgresProjectRepository(pool) : new InMemoryProjectRepository();
  const audit: IAuditRepository = pool ? new PostgresAuditRepository(pool) : new InMemoryAuditRepository();
  const projectFinanceStore = pool ? new PostgresProjectFinanceStore(pool) : new MemoryProjectFinanceStore(
    (projectId, id) => expenseCaptureStore instanceof MemoryExpenseCaptureStore ? expenseCaptureStore.reviewedLinesForExpense(projectId, id) : [],
  );
  const expenseCaptureStore: PostgresExpenseCaptureStore | MemoryExpenseCaptureStore = pool
    ? new PostgresExpenseCaptureStore(pool) : new MemoryExpenseCaptureStore(projectFinanceStore);
  const files = pool ? new PostgresFileRepository(pool) : new InMemoryFileRepository(id => expenseCaptureStore.hasFile(id));
  const fileStorage = new VercelBlobFileStorage();
  const expenseAiKey = process.env.OPENAI_API_KEY?.trim();
  const expenseAnalysis = process.env.EXPENSE_AI_ENABLED === "true" && expenseAiKey ? {
    analyzer: new OpenAiExpenseAnalyzer(expenseAiKey, process.env.EXPENSE_AI_MODEL?.trim() || "gpt-4.1-mini"),
    storage: fileStorage, gate: cooldown,
  } : undefined;
  const blobCleanupQueue = pool ? new PostgresBlobCleanupQueue(pool) : new InMemoryBlobCleanupQueue();
  const professionalDocuments = pool ? new PostgresProfessionalDocumentRepository(pool) : new InMemoryProfessionalDocumentRepository();
  const solicitudes: ISolicitudRepository = pool ? new PostgresSolicitudRepository(pool) : new InMemorySolicitudRepository();
  const opportunities: IOpportunityRepository = pool ? new PostgresOpportunityRepository(pool) : new InMemoryOpportunityRepository();
  const estimates: IEstimateRepository = pool ? new PostgresEstimateRepository(pool) : new InMemoryEstimateRepository();
  const changes: IChangeOrderRepository = pool ? new PostgresChangeOrderRepository(pool, async (client, input) => {
    const customer = input.project.clienteId === null ? null : await new PostgresUserRepository(client, hasher).findById(input.project.clienteId);
    if (!customer || customer.rol !== "cliente") throw new Error("CHANGE_ORDER_CLIENT_NOT_AVAILABLE");
    const post = input.order.payload.scopeAdjustment?.type === "deduction" ? postClientCredit : postClientReceivable;
    await post(new PgProjectFinanceRepository(client), {
      projectId: input.project.id, clientId: customer.id, clientName: customer.nombre,
      sourceType: "change_order", sourceId: String(input.order.id),
      baseCents: Math.round(input.fiscalSnapshot.baseAmount * 100),
      taxCents: Math.round(input.fiscalSnapshot.vatAmount * 100),
      grossCents: Math.round(input.fiscalSnapshot.totalAmount * 100),
      actorId: input.actorId, occurredAt: input.order.aprobadoAt!.toISOString(),
    });
  }) : new InMemoryChangeOrderRepository(projects);
  const catalog: ICatalogRepository = pool ? new PostgresCatalogRepository(pool) : new InMemoryCatalogRepository();
  const activationTokens: IActivationTokenRepository = pool
    ? new PostgresActivationTokenRepository(pool, createAccountAccessCipher(process.env.ACCOUNT_ACCESS_ENCRYPTION_KEY))
    : new InMemoryActivationTokenRepository(users as InMemoryUserRepository);
  configureActivationPasswordHasher(value => hasher.hash(value));
  const activation = new AccountActivationUseCases(users, activationTokens, new ResendTransactionalEmail(process.env.RESEND_API_KEY, process.env.EMAIL_FROM), process.env.APP_URL ?? "http://localhost:5173", undefined, events, cooldown);

  // Development-only seed. Production identities are provisioned through the audited user flow.
  if (isProduction && [process.env.SEED_ADMIN_EMAIL, process.env.SEED_ADMIN_PASSWORD, process.env.SEED_ADMIN_NAME].some(Boolean)) {
    throw new Error("Las variables SEED_ADMIN_* están prohibidas en producción");
  }
  const seedEmail = isProduction ? undefined : process.env.SEED_ADMIN_EMAIL ?? "admin@reformapro.local";
  const seedPassword = isProduction ? undefined : process.env.SEED_ADMIN_PASSWORD ?? "ChangeMe_123!";
  if (seedEmail && seedPassword && !(await users.findByEmail(seedEmail))) {
    await users.save({
      id: 1,
      email: Email.of(seedEmail),
      nombre: process.env.SEED_ADMIN_NAME ?? "Administrador Hogaria",
      rol: "admin",
      activo: true,
      createdAt: new Date(),
    }, await hasher.hash(seedPassword));
  }

  // ── Cross-cutting: audit subscriber ───────────────────────────
  const auditor = new AuditSubscriber(events, audit);
  auditor.start();
  const notifications = new ClientNotifications(users, projects, estimates, files, solicitudes,
    pool ? new PostgresNoticeStore(pool) : new MemoryNoticeStore(),
    new ResendClientNotifications(process.env.RESEND_API_KEY, process.env.EMAIL_FROM, process.env.APP_URL));
  if (process.env.CLIENT_NOTIFICATIONS_ENABLED === "true") notifications.start(events, !!pool);
  const userNotifications = new UserNotifications(
    users, projects, estimates, files,
    pool ? new PostgresUserNotificationStore(pool) : new MemoryUserNotificationStore(),
    new ResendUserNotifications(process.env.CLIENT_NOTIFICATIONS_ENABLED === "true" ? process.env.RESEND_API_KEY : undefined, process.env.EMAIL_FROM, process.env.APP_URL),
  );

  // ── Use cases ──────────────────────────────────────────────────
  const workStore = pool ? new PostgresWorkStore(pool) : new MemoryWorkStore();
  const estimateCases = new EstimateUseCases(users, opportunities, estimates, projects, events, sigCrypto, pool ? new PostgresCommercialTransaction(pool, hasher) : undefined, cooldown, projectFinanceStore);
  const useCases = {
    login:                      new LoginUseCase(users, tokens, events, cooldown),
    notifications,
    userNotifications,
    createUser:                 new CreateUserUseCase(users, hasher, generateTempPassword, events, activation),
    updateUser:                 new UpdateUserUseCase(users),
    deleteUser:                 new DeleteUserUseCase(users, events),
    listUsers:                  new ListUsersUseCase(users),
    updateProject:              new UpdateProjectUseCase(users, projects, events),
    synchronizeProjectMilestones: new SynchronizeProjectMilestonesUseCase(users, projects, estimates, changes, events),
    listProjects:               new ListProjectsUseCase(users, projects),
    getProject:                 new GetProjectUseCase(users, projects),
    assignProjectProfessional:  new AssignProjectProfessionalUseCase(users, projects),
    unassignProjectProfessional:new UnassignProjectProfessionalUseCase(users, projects),
    archiveProject:             new ArchiveProjectUseCase(users, projects, events),
    queryAuditLog:              new QueryAuditLogUseCase(users, audit),
    submitSolicitud:            new SubmitSolicitudUseCase(solicitudes, cooldown,
      pool
        ? async () => { await notifications.retry(1).catch(() => console.error("LEAD_CONFIRMATION_DISPATCH_FAILED")); }
        : (solicitudId) => notifications.receiveLead(solicitudId)),
    listSolicitudes:            new ListSolicitudesUseCase(users, solicitudes),
    updateSolicitudStatus:      new UpdateSolicitudStatusUseCase(users, solicitudes),
    uploadFile:                 new UploadFileUseCase(users, projects, files, fileStorage, events, blobCleanupQueue),
    expenseUpload:              new ExpenseUploadUseCases(users, projects, files, fileStorage, blobCleanupQueue, cooldown, events),
    deleteFile:                 new DeleteFileUseCase(users, projects, files, fileStorage),
    listFiles:                  new ListFilesUseCase(users, projects, files),
    downloadFile:               new DownloadFileUseCase(users, projects, files, fileStorage),
    opportunities:              new OpportunityUseCases(users, opportunities, events, solicitudes),
    estimates:                  estimateCases,
    estimateDocuments: new EstimateDocumentUseCases(users,estimateCases,new PdfEstimateRenderer(),cooldown),
    changes:                    new ChangeOrderUseCases(users, projects, changes, cooldown, events, pool ? undefined : projectFinanceStore),
    catalog:                    new CatalogUseCases(users, catalog),
    activation,
    work: new WorkTrackingUseCases(users, projects, workStore),
    professionalDocuments: new ProfessionalDocumentUseCases(users, professionalDocuments, fileStorage, blobCleanupQueue),
    professionalProfiles: new ProfessionalProfileUseCases(users, projects, pool ? new PostgresProfessionalProfileStore(pool) : new MemoryProfessionalProfileStore()),
    retryPendingDeletions: new RetryPendingDeletionsUseCase(files, professionalDocuments, fileStorage, projects, blobCleanupQueue),
    projectFinance: new ProjectFinanceUseCases(users, projects, projectFinanceStore, randomUUID, undefined, estimates, changes, sigCrypto, files),
    expenseCaptures: new ExpenseCaptureUseCases(users, projects, files, expenseCaptureStore, randomUUID, expenseAnalysis, projectFinanceStore),
  };

  return { users, tokens, useCases };
}
