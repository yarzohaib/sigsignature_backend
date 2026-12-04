/**
 * Admin Panel operations: admin members (roles), notifications & system alerts,
 * contact inbox, and per-admin preferences.
 */
const { query, ensureAdminTables, paginate, pageResult, recordAuditLog, notifyAdmins } = require("./admin/db");
const { getEnvSuperAdmins, ADMIN_ROLES } = require("../middleware/admin.middleware");
const { NotFoundError, BadRequestError, ForbiddenError } = require("../utils/errors");

const DEFAULT_PREFERENCES = {
  emailDigest: false,
  notifySignups: true,
  notifyContact: true,
  notifyAccountDeletions: true,
  defaultListSize: 20,
};

const NOTIFICATION_TYPES_BY_PREF = {
  notifySignups: "user.signup",
  notifyContact: "contact.submit",
  notifyAccountDeletions: "user.account_deleted",
};

async function getPreferences(email) {
  await ensureAdminTables();
  const res = await query(`SELECT "preferences" FROM "AdminMember" WHERE "email" = $1`, [String(email).toLowerCase()]);
  return { ...DEFAULT_PREFERENCES, ...(res.rows[0]?.preferences || {}) };
}

/** Live checks of platform configuration, shown as system alerts in the notification centre. */
async function computeSystemAlerts() {
  const alerts = [];
  let inboxUnread = 0;
  const add = (id, severity, title, message, link = null) =>
    alerts.push({ id: `system:${id}`, type: "system.alert", severity, title, message, link, createdAt: new Date().toISOString(), isRead: false, isSystem: true });

  if (String(process.env.MAIL_ENABLED || "").trim() !== "true") {
    add("mail", "warning", "Transactional email is disabled", "MAIL_ENABLED is not \"true\", so verification, reset and invite emails are not being sent.");
  }
  if (!process.env.S3_BUCKET) {
    add("s3", "warning", "Image uploads are not configured", "S3_BUCKET is not set. Avatar, logo and blog image uploads will fail.");
  }
  if (!process.env.INTEGRATION_ENCRYPTION_KEY && (process.env.GOOGLE_CLIENT_ID || process.env.ZOHO_CLIENT_ID)) {
    add("enc", "critical", "Integration encryption key missing", "INTEGRATION_ENCRYPTION_KEY is required to store Gmail/Zoho tokens securely.");
  }
  try {
    await ensureAdminTables();
    const [inbox, scheduled, suspended] = await Promise.all([
      query(`SELECT COUNT(*)::int AS count FROM "ContactSubmission" WHERE "status" = 'new'`),
      query(`SELECT COUNT(*)::int AS count FROM "BlogPost" WHERE "status" = 'scheduled' AND "scheduledAt" > NOW() AND "scheduledAt" <= NOW() + INTERVAL '24 hours'`),
      query(`SELECT COUNT(*)::int AS count FROM "User" WHERE "isActive" = false`),
    ]);
    const unread = Number(inbox.rows[0]?.count || 0);
    inboxUnread = unread;
    if (unread > 0) add("inbox", "info", `${unread} unanswered contact ${unread === 1 ? "message" : "messages"}`, "New messages are waiting in the inbox.", "/admin/inbox");
    const soon = Number(scheduled.rows[0]?.count || 0);
    if (soon > 0) add("scheduled", "info", `${soon} blog ${soon === 1 ? "post goes" : "posts go"} live in the next 24 hours`, "Review scheduled posts before they publish.", "/admin/blog?status=scheduled");
    const s = Number(suspended.rows[0]?.count || 0);
    if (s > 0) add("suspended", "info", `${s} suspended ${s === 1 ? "account" : "accounts"}`, "Suspended users cannot sign in.", "/admin/users?status=suspended");
  } catch (err) {
    console.warn("[Admin Alerts] Failed to compute alerts:", err.message || err);
  }
  return { alerts, inboxUnread };
}

const adminOpsService = {
  getPreferences,

  // ─── ADMIN MEMBERS ───────────────────────────────────────────────────────────
  async listAdmins() {
    await ensureAdminTables();
    const envAdmins = Array.from(getEnvSuperAdmins());
    const rows = await query(`SELECT "email", "role", "addedBy", "createdAt", "updatedAt" FROM "AdminMember" ORDER BY "createdAt" ASC`);
    const emails = Array.from(new Set([...envAdmins, ...rows.rows.map((r) => r.email)]));
    const users = emails.length
      ? await query(
          `SELECT "id", LOWER("email") AS "email", "firstName", "lastName", "avatarUrl" FROM "User" WHERE LOWER("email") = ANY($1)`,
          [emails]
        )
      : { rows: [] };
    const userByEmail = new Map(users.rows.map((u) => [u.email, u]));
    const items = [
      ...envAdmins.map((email) => ({ email, role: "superadmin", source: "env", addedBy: null, createdAt: null })),
      ...rows.rows
        .filter((r) => !envAdmins.includes(r.email) && ADMIN_ROLES.includes(r.role))
        .map((r) => ({ email: r.email, role: r.role, source: "panel", addedBy: r.addedBy, createdAt: r.createdAt })),
    ];
    return items.map((a) => ({ ...a, user: userByEmail.get(a.email) || null }));
  },

  async upsertAdmin({ email, role }, adminUser, ip) {
    const normalized = String(email || "").trim().toLowerCase();
    if (!ADMIN_ROLES.includes(role) || role === "superadmin") {
      throw new BadRequestError("Role must be admin or editor. Super admins are configured with the ADMIN_EMAILS environment variable.");
    }
    if (getEnvSuperAdmins().has(normalized)) {
      throw new ForbiddenError("This account is a super admin (ADMIN_EMAILS) and cannot be changed here", "ADMIN_PROTECTED_ACCOUNT");
    }
    const user = await query(`SELECT "id" FROM "User" WHERE LOWER("email") = $1 LIMIT 1`, [normalized]);
    if (!user.rows[0]) {
      throw new NotFoundError("No Sig Signature account uses this email. Ask them to sign up first.", "USER_NOT_FOUND");
    }
    await ensureAdminTables();
    await query(
      `INSERT INTO "AdminMember" ("email", "role", "addedBy") VALUES ($1, $2, $3)
       ON CONFLICT ("email") DO UPDATE SET "role" = EXCLUDED."role", "updatedAt" = NOW()`,
      [normalized, role, adminUser.email]
    );
    await recordAuditLog({ adminUser, action: "admin.grant", targetType: "AdminMember", targetId: normalized, metadata: { role }, ip });
    return this.listAdmins();
  },

  async removeAdmin(email, adminUser, ip) {
    const normalized = String(email || "").trim().toLowerCase();
    if (getEnvSuperAdmins().has(normalized)) {
      throw new ForbiddenError("Super admins are configured with ADMIN_EMAILS and cannot be removed here", "ADMIN_PROTECTED_ACCOUNT");
    }
    if (normalized === String(adminUser.email).toLowerCase()) {
      throw new ForbiddenError("You cannot remove your own admin access", "ADMIN_SELF_ACTION");
    }
    await ensureAdminTables();
    const res = await query(`DELETE FROM "AdminMember" WHERE "email" = $1 RETURNING "role"`, [normalized]);
    if (!res.rows[0] || !ADMIN_ROLES.includes(res.rows[0].role)) throw new NotFoundError("Admin member not found");
    await recordAuditLog({ adminUser, action: "admin.revoke", targetType: "AdminMember", targetId: normalized, metadata: { role: res.rows[0].role }, ip });
    return this.listAdmins();
  },

  // ─── PREFERENCES ─────────────────────────────────────────────────────────────
  async updatePreferences(adminUser, prefs) {
    await ensureAdminTables();
    const email = String(adminUser.email).toLowerCase();
    const current = await getPreferences(email);
    const next = { ...current, ...prefs };
    await query(
      `INSERT INTO "AdminMember" ("email", "role", "preferences", "addedBy") VALUES ($1, $2, $3, $1)
       ON CONFLICT ("email") DO UPDATE SET "preferences" = EXCLUDED."preferences", "updatedAt" = NOW()`,
      // Env super admins get a non-granting placeholder role so this row never grants access by itself
      // (e.g. if they are later removed from ADMIN_EMAILS).
      [email, adminUser.role === "superadmin" ? "none" : adminUser.role, JSON.stringify(next)]
    );
    return next;
  },

  // ─── NOTIFICATIONS ───────────────────────────────────────────────────────────
  async listNotifications(adminUser, { filter = "all", page, limit } = {}) {
    await ensureAdminTables();
    const email = String(adminUser.email).toLowerCase();
    const prefs = await getPreferences(email);
    const muted = Object.entries(NOTIFICATION_TYPES_BY_PREF)
      .filter(([pref]) => prefs[pref] === false)
      .map(([, type]) => type);

    const p = paginate(page, limit, { defaultLimit: 20 });
    const conds = [];
    const params = [email];
    if (muted.length) {
      params.push(muted);
      conds.push(`NOT (n."type" = ANY($${params.length}))`);
    }
    if (filter === "unread") conds.push(`r."notificationId" IS NULL`);
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const base = `FROM "AdminNotification" n
                  LEFT JOIN "AdminNotificationRead" r ON r."notificationId" = n."id" AND r."adminEmail" = $1
                  ${where}`;

    const [countRes, unreadRes, rowsRes, system] = await Promise.all([
      query(`SELECT COUNT(*)::int AS count ${base}`, params),
      query(
        `SELECT COUNT(*)::int AS count FROM "AdminNotification" n
         LEFT JOIN "AdminNotificationRead" r ON r."notificationId" = n."id" AND r."adminEmail" = $1
         WHERE r."notificationId" IS NULL ${muted.length ? `AND NOT (n."type" = ANY($2))` : ""}`,
        muted.length ? [email, muted] : [email]
      ),
      query(
        `SELECT n.*, (r."notificationId" IS NOT NULL) AS "isRead" ${base}
         ORDER BY n."createdAt" DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, p.limit, p.offset]
      ),
      computeSystemAlerts(),
    ]);

    return {
      ...pageResult(rowsRes.rows, Number(countRes.rows[0]?.count || 0), p),
      unreadCount: Number(unreadRes.rows[0]?.count || 0),
      alerts: system.alerts,
      inboxUnread: system.inboxUnread,
    };
  },

  async markNotificationsRead(adminUser, { ids, all }) {
    await ensureAdminTables();
    const email = String(adminUser.email).toLowerCase();
    if (all) {
      await query(
        `INSERT INTO "AdminNotificationRead" ("notificationId", "adminEmail")
         SELECT n."id", $1 FROM "AdminNotification" n
         ON CONFLICT DO NOTHING`,
        [email]
      );
    } else if (Array.isArray(ids) && ids.length) {
      await query(
        `INSERT INTO "AdminNotificationRead" ("notificationId", "adminEmail")
         SELECT n."id", $1 FROM "AdminNotification" n WHERE n."id" = ANY($2)
         ON CONFLICT DO NOTHING`,
        [email, ids]
      );
    }
    return { ok: true };
  },

  // ─── CONTACT INBOX ───────────────────────────────────────────────────────────
  async recordContactSubmission({ name, email, about, emailClient, message }) {
    try {
      await ensureAdminTables();
      const { randomUUID } = require("crypto");
      const id = randomUUID();
      await query(
        `INSERT INTO "ContactSubmission" ("id", "name", "email", "about", "emailClient", "message") VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, name, email, about || null, emailClient || null, message]
      );
      await notifyAdmins({
        type: "contact.submit",
        title: `New contact message from ${name}`,
        message: `${about ? `${about}: ` : ""}${String(message).slice(0, 140)}`,
        link: `/admin/inbox?id=${id}`,
      });
    } catch (err) {
      console.warn("[Admin Inbox] Failed to store contact submission:", err.message || err);
    }
  },

  async listContactSubmissions({ status = "", search = "", page, limit } = {}) {
    await ensureAdminTables();
    const p = paginate(page, limit);
    const conds = [];
    const params = [];
    if (status) {
      params.push(status);
      conds.push(`"status" = $${params.length}`);
    }
    const term = String(search || "").trim();
    if (term) {
      params.push(`%${term}%`);
      conds.push(`("name" ILIKE $${params.length} OR "email" ILIKE $${params.length} OR "message" ILIKE $${params.length})`);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const countRes = await query(`SELECT COUNT(*)::int AS count FROM "ContactSubmission" ${where}`, params);
    const rows = await query(
      `SELECT * FROM "ContactSubmission" ${where} ORDER BY "createdAt" DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, p.limit, p.offset]
    );
    const counts = await query(
      `SELECT COUNT(*)::int AS "all",
              COUNT(*) FILTER (WHERE "status" = 'new')::int AS "new",
              COUNT(*) FILTER (WHERE "status" = 'in_progress')::int AS "in_progress",
              COUNT(*) FILTER (WHERE "status" = 'resolved')::int AS "resolved"
       FROM "ContactSubmission"`
    );
    return { ...pageResult(rows.rows, Number(countRes.rows[0]?.count || 0), p), counts: counts.rows[0] };
  },

  async updateContactSubmission(id, { status }, adminUser, ip) {
    await ensureAdminTables();
    const res = await query(
      `UPDATE "ContactSubmission" SET "status" = $1, "handledBy" = $2, "updatedAt" = NOW() WHERE "id" = $3 RETURNING *`,
      [status, adminUser.email, id]
    );
    if (!res.rows[0]) throw new NotFoundError("Message not found");
    await recordAuditLog({ adminUser, action: "inbox.update", targetType: "ContactSubmission", targetId: id, metadata: { status }, ip });
    return res.rows[0];
  },

  async deleteContactSubmission(id, adminUser, ip) {
    await ensureAdminTables();
    const res = await query(`DELETE FROM "ContactSubmission" WHERE "id" = $1 RETURNING "id", "email"`, [id]);
    if (!res.rows[0]) throw new NotFoundError("Message not found");
    await recordAuditLog({ adminUser, action: "inbox.delete", targetType: "ContactSubmission", targetId: id, metadata: { email: res.rows[0].email }, ip });
    return { deleted: true, id };
  },
};

module.exports = adminOpsService;
