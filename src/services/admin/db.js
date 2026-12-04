/**
 * Shared Postgres pool + schema bootstrap for the Admin Panel / CMS.
 *
 * The admin & CMS tables are not part of the Prisma contract (see prisma/schema.prisma
 * for documentation only), so they are created idempotently on first use with
 * `CREATE TABLE IF NOT EXISTS`, the same pattern the project uses in scripts/migrate-*.js.
 */
const { Pool } = require("pg");
const { randomUUID } = require("crypto");

let pool = null;

function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number(process.env.ADMIN_DB_POOL_MAX || 5),
    });
    pool.on("error", (err) => {
      console.error("[Admin DB] Idle client error:", err.message || err);
    });
  }
  return pool;
}

function query(sql, params) {
  return getPool().query(sql, params);
}

let tablesReadyPromise = null;

function ensureAdminTables() {
  if (tablesReadyPromise) return tablesReadyPromise;
  tablesReadyPromise = (async () => {
    await query(`
      CREATE TABLE IF NOT EXISTS "BlogPost" (
        "id" TEXT PRIMARY KEY,
        "title" TEXT NOT NULL,
        "slug" TEXT NOT NULL UNIQUE,
        "description" TEXT NOT NULL DEFAULT '',
        "content" TEXT NOT NULL,
        "category" TEXT NOT NULL DEFAULT 'General',
        "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
        "featuredImage" TEXT,
        "thumbnail" TEXT,
        "metaTitle" TEXT,
        "metaDescription" TEXT,
        "authorName" TEXT NOT NULL DEFAULT 'Sig Signature Team',
        "status" TEXT NOT NULL DEFAULT 'draft',
        "scheduledAt" TIMESTAMPTZ,
        "publishedAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE "BlogPost" ADD COLUMN IF NOT EXISTS "authorRole" TEXT;
      ALTER TABLE "BlogPost" ADD COLUMN IF NOT EXISTS "createdBy" TEXT;
      ALTER TABLE "BlogPost" ADD COLUMN IF NOT EXISTS "updatedBy" TEXT;
      CREATE INDEX IF NOT EXISTS "BlogPost_status_idx" ON "BlogPost" ("status");

      CREATE TABLE IF NOT EXISTS "SignatureTemplate" (
        "id" TEXT PRIMARY KEY,
        "slug" TEXT NOT NULL UNIQUE,
        "name" TEXT NOT NULL,
        "category" TEXT NOT NULL DEFAULT 'Minimal',
        "description" TEXT NOT NULL DEFAULT '',
        "thumbnail" TEXT,
        "config" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "isPublished" BOOLEAN NOT NULL DEFAULT true,
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS "PageContent" (
        "id" TEXT PRIMARY KEY,
        "slug" TEXT NOT NULL UNIQUE,
        "title" TEXT NOT NULL,
        "metaTitle" TEXT,
        "metaDescription" TEXT,
        "sections" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "isPublished" BOOLEAN NOT NULL DEFAULT true,
        "updatedBy" TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS "AuditLog" (
        "id" TEXT PRIMARY KEY,
        "actorId" TEXT NOT NULL,
        "actorEmail" TEXT NOT NULL,
        "action" TEXT NOT NULL,
        "targetType" TEXT NOT NULL,
        "targetId" TEXT,
        "metadata" JSONB,
        "ip" TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog" ("createdAt" DESC);

      CREATE TABLE IF NOT EXISTS "SystemSetting" (
        "id" TEXT PRIMARY KEY,
        "key" TEXT NOT NULL UNIQUE,
        "value" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "description" TEXT,
        "updatedBy" TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS "AdminMember" (
        "email" TEXT PRIMARY KEY,
        "role" TEXT NOT NULL DEFAULT 'editor',
        "preferences" JSONB NOT NULL DEFAULT '{}'::jsonb,
        "addedBy" TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS "AdminNotification" (
        "id" TEXT PRIMARY KEY,
        "type" TEXT NOT NULL,
        "severity" TEXT NOT NULL DEFAULT 'info',
        "title" TEXT NOT NULL,
        "message" TEXT NOT NULL DEFAULT '',
        "link" TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS "AdminNotification_createdAt_idx" ON "AdminNotification" ("createdAt" DESC);

      CREATE TABLE IF NOT EXISTS "AdminNotificationRead" (
        "notificationId" TEXT NOT NULL,
        "adminEmail" TEXT NOT NULL,
        "readAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("notificationId", "adminEmail")
      );

      CREATE TABLE IF NOT EXISTS "ContactSubmission" (
        "id" TEXT PRIMARY KEY,
        "name" TEXT NOT NULL,
        "email" TEXT NOT NULL,
        "about" TEXT,
        "emailClient" TEXT,
        "message" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'new',
        "handledBy" TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS "ContactSubmission_createdAt_idx" ON "ContactSubmission" ("createdAt" DESC);

      -- Notifications sent by admins to users (shown in the dashboard bell).
      -- One row per broadcast; audience is resolved when a user reads their notifications.
      CREATE TABLE IF NOT EXISTS "UserNotification" (
        "id" TEXT PRIMARY KEY,
        "title" TEXT NOT NULL,
        "message" TEXT NOT NULL DEFAULT '',
        "link" TEXT,
        "linkLabel" TEXT,
        "tone" TEXT NOT NULL DEFAULT 'info',
        "audience" TEXT NOT NULL DEFAULT 'all',
        "userId" TEXT,
        "recipientCount" INTEGER NOT NULL DEFAULT 0,
        "sentBy" TEXT NOT NULL,
        "expiresAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS "UserNotification_createdAt_idx" ON "UserNotification" ("createdAt" DESC);
      CREATE INDEX IF NOT EXISTS "UserNotification_userId_idx" ON "UserNotification" ("userId");

      CREATE TABLE IF NOT EXISTS "UserNotificationRead" (
        "notificationId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "readAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("notificationId", "userId")
      );
    `);
  })().catch((err) => {
    // Allow a retry on the next call instead of caching a rejected promise forever.
    tablesReadyPromise = null;
    throw err;
  });
  return tablesReadyPromise;
}

function paginate(page, limit, { defaultLimit = 20, maxLimit = 100 } = {}) {
  const safePage = Math.max(1, Math.floor(Number(page)) || 1);
  const safeLimit = Math.min(maxLimit, Math.max(1, Math.floor(Number(limit)) || defaultLimit));
  return { page: safePage, limit: safeLimit, offset: (safePage - 1) * safeLimit };
}

function pageResult(items, total, { page, limit }) {
  return {
    items,
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

/**
 * Record an admin action in the audit trail. Never throws (auditing must not break the action).
 */
async function recordAuditLog({ adminUser, action, targetType, targetId = null, metadata = null, ip = null }) {
  if (!adminUser?.id) return;
  try {
    await ensureAdminTables();
    await query(
      `INSERT INTO "AuditLog" ("id", "actorId", "actorEmail", "action", "targetType", "targetId", "metadata", "ip")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        randomUUID(),
        adminUser.id,
        adminUser.email || "unknown",
        action,
        targetType,
        targetId,
        metadata ? JSON.stringify(metadata) : null,
        ip,
      ]
    );
  } catch (err) {
    console.warn("[Admin Audit] Failed to record audit log:", err.message || err);
  }
}

/**
 * Create an admin notification. Never throws: it is called from user-facing flows
 * (signup, contact form, account deletion) that must not fail because of it.
 */
async function notifyAdmins({ type, title, message = "", link = null, severity = "info" }) {
  try {
    await ensureAdminTables();
    await query(
      `INSERT INTO "AdminNotification" ("id", "type", "severity", "title", "message", "link")
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), type, severity, String(title).slice(0, 200), String(message).slice(0, 1000), link]
    );
  } catch (err) {
    console.warn("[Admin Notify] Failed to create notification:", err.message || err);
  }
}

module.exports = {
  getPool,
  query,
  ensureAdminTables,
  paginate,
  pageResult,
  recordAuditLog,
  notifyAdmins,
};
