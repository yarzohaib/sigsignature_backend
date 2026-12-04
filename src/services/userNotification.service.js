/**
 * Notifications that admins send to users. They appear in the bell on the user dashboard.
 *
 * A broadcast is stored once. Who sees it is decided when a user loads their notifications:
 *   - all:  every active account
 *   - pro:  accounts with an active Pro plan at read time
 *   - free: accounts without an active Pro plan at read time
 *   - user: one specific account
 * Read receipts are stored per user in "UserNotificationRead".
 */
const { randomUUID } = require("crypto");
const { query, ensureAdminTables, paginate, pageResult, recordAuditLog } = require("./admin/db");
const { NotFoundError } = require("../utils/errors");

const IS_PRO = `(u."proTrialUntil" IS NOT NULL AND u."proTrialUntil" > NOW())`;

/** SQL condition: notification n is visible to user u. */
const VISIBLE_TO_USER = `
  (n."expiresAt" IS NULL OR n."expiresAt" > NOW())
  AND (
    n."audience" = 'all'
    OR (n."audience" = 'user' AND n."userId" = u."id")
    OR (n."audience" = 'pro' AND ${IS_PRO})
    OR (n."audience" = 'free' AND NOT ${IS_PRO})
  )`;

const AUDIENCE_COUNT_SQL = {
  all: `SELECT COUNT(*)::int AS count FROM "User" u WHERE u."isActive" = true`,
  pro: `SELECT COUNT(*)::int AS count FROM "User" u WHERE u."isActive" = true AND ${IS_PRO}`,
  free: `SELECT COUNT(*)::int AS count FROM "User" u WHERE u."isActive" = true AND NOT ${IS_PRO}`,
};

function toPublic(row) {
  return {
    id: row.id,
    title: row.title,
    message: row.message,
    link: row.link || null,
    linkLabel: row.linkLabel || null,
    tone: row.tone,
    createdAt: row.createdAt,
    isRead: Boolean(row.isRead),
  };
}

const userNotificationService = {
  // ─── Admin ──────────────────────────────────────────────────────────────────
  async countAudience(audience) {
    await ensureAdminTables();
    if (!AUDIENCE_COUNT_SQL[audience]) return 1;
    const res = await query(AUDIENCE_COUNT_SQL[audience]);
    return Number(res.rows[0]?.count || 0);
  },

  async send(body, adminUser, ip) {
    await ensureAdminTables();
    let userId = null;
    let recipientEmail = null;
    if (body.audience === "user") {
      const res = await query(`SELECT "id", "email" FROM "User" WHERE LOWER("email") = $1 LIMIT 1`, [body.userEmail]);
      if (!res.rows[0]) throw new NotFoundError("No account uses that email address");
      userId = res.rows[0].id;
      recipientEmail = res.rows[0].email;
    }
    const recipientCount = body.audience === "user" ? 1 : await this.countAudience(body.audience);
    const expiresAt = body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86400000) : null;
    const id = randomUUID();
    const res = await query(
      `INSERT INTO "UserNotification"
         ("id", "title", "message", "link", "linkLabel", "tone", "audience", "userId", "recipientCount", "sentBy", "expiresAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        id,
        body.title,
        body.message || "",
        body.link || null,
        body.link ? body.linkLabel || null : null,
        body.tone,
        body.audience,
        userId,
        recipientCount,
        adminUser.email,
        expiresAt,
      ]
    );
    await recordAuditLog({
      adminUser,
      action: "notification.send",
      targetType: "UserNotification",
      targetId: id,
      metadata: { title: body.title, audience: body.audience, email: recipientEmail, recipients: recipientCount },
      ip,
    });
    return { ...res.rows[0], recipientEmail, readCount: 0 };
  },

  async list({ page, limit } = {}) {
    await ensureAdminTables();
    const p = paginate(page, limit);
    const countRes = await query(`SELECT COUNT(*)::int AS count FROM "UserNotification"`);
    const rows = await query(
      `SELECT n.*, u."email" AS "recipientEmail",
              (SELECT COUNT(*)::int FROM "UserNotificationRead" r WHERE r."notificationId" = n."id") AS "readCount"
       FROM "UserNotification" n
       LEFT JOIN "User" u ON u."id" = n."userId"
       ORDER BY n."createdAt" DESC
       LIMIT $1 OFFSET $2`,
      [p.limit, p.offset]
    );
    return pageResult(rows.rows, Number(countRes.rows[0]?.count || 0), p);
  },

  async remove(id, adminUser, ip) {
    await ensureAdminTables();
    const res = await query(`DELETE FROM "UserNotification" WHERE "id" = $1 RETURNING "title", "audience"`, [id]);
    if (!res.rows[0]) throw new NotFoundError("Notification not found");
    await query(`DELETE FROM "UserNotificationRead" WHERE "notificationId" = $1`, [id]);
    await recordAuditLog({
      adminUser,
      action: "notification.delete",
      targetType: "UserNotification",
      targetId: id,
      metadata: { title: res.rows[0].title, audience: res.rows[0].audience },
      ip,
    });
    return { deleted: true };
  },

  // ─── User ───────────────────────────────────────────────────────────────────
  async listForUser(userId, { limit } = {}) {
    await ensureAdminTables();
    const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
    const [rows, unread] = await Promise.all([
      query(
        `SELECT n.*, (r."notificationId" IS NOT NULL) AS "isRead"
         FROM "UserNotification" n
         JOIN "User" u ON u."id" = $1
         LEFT JOIN "UserNotificationRead" r ON r."notificationId" = n."id" AND r."userId" = $1
         WHERE ${VISIBLE_TO_USER}
         ORDER BY n."createdAt" DESC
         LIMIT $2`,
        [userId, safeLimit]
      ),
      query(
        `SELECT COUNT(*)::int AS count
         FROM "UserNotification" n
         JOIN "User" u ON u."id" = $1
         LEFT JOIN "UserNotificationRead" r ON r."notificationId" = n."id" AND r."userId" = $1
         WHERE ${VISIBLE_TO_USER} AND r."notificationId" IS NULL`,
        [userId]
      ),
    ]);
    return { items: rows.rows.map(toPublic), unreadCount: Number(unread.rows[0]?.count || 0) };
  },

  async markReadForUser(userId, { ids, all }) {
    await ensureAdminTables();
    const filter = all ? "" : `AND n."id" = ANY($2)`;
    const params = all ? [userId] : [userId, ids];
    await query(
      `INSERT INTO "UserNotificationRead" ("notificationId", "userId")
       SELECT n."id", $1
       FROM "UserNotification" n
       JOIN "User" u ON u."id" = $1
       WHERE ${VISIBLE_TO_USER} ${filter}
       ON CONFLICT DO NOTHING`,
      params
    );
    return this.listForUser(userId);
  },
};

module.exports = userNotificationService;
