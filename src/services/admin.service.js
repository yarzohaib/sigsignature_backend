/**
 * Admin Panel: platform data (dashboard, users, signatures, teams, integrations, activity).
 *
 * Plan model: there is no "plan" column. A user is "Pro" while `proTrialUntil` is in the future
 * (granted through referrals or by an admin from this panel).
 */
const { getPool, query, ensureAdminTables, paginate, pageResult, recordAuditLog } = require("./admin/db");
const { getEnvSuperAdmins } = require("../middleware/admin.middleware");
const { NotFoundError, BadRequestError, ForbiddenError } = require("../utils/errors");

const IS_PRO_SQL = `(u."proTrialUntil" IS NOT NULL AND u."proTrialUntil" > NOW())`;

function buildDailySeries(rows, days = 30) {
  const counts = new Map();
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() - i);
    counts.set(d.toISOString().slice(0, 10), 0);
  }
  for (const row of rows) {
    const key = row.day instanceof Date ? row.day.toISOString().slice(0, 10) : String(row.day).slice(0, 10);
    if (counts.has(key)) counts.set(key, Number(row.count) || 0);
  }
  return Array.from(counts.entries()).map(([date, count]) => ({ date, count }));
}

async function safeCount(sql, params = []) {
  try {
    const res = await query(sql, params);
    return Number(res.rows[0]?.count || 0);
  } catch (err) {
    console.warn("[Admin Stats] count query failed:", err.message || err);
    return 0;
  }
}

async function safeRows(sql, params = []) {
  try {
    const res = await query(sql, params);
    return res.rows || [];
  } catch (err) {
    console.warn("[Admin Stats] rows query failed:", err.message || err);
    return [];
  }
}

function toUserSummary(r) {
  const isPro = Boolean(r.proTrialUntil && new Date(r.proTrialUntil).getTime() > Date.now());
  return {
    id: r.id,
    email: r.email,
    firstName: r.firstName,
    lastName: r.lastName,
    companyName: r.companyName ?? null,
    avatarUrl: r.avatarUrl ?? null,
    isActive: r.isActive !== false,
    isVerified: Boolean(r.isVerified),
    plan: isPro ? "pro" : "free",
    proTrialUntil: r.proTrialUntil || null,
    referralCount: Number(r.referralCount || 0),
    signatureCount: Number(r.signatureCount || 0),
    lastActiveAt: r.lastActiveAt || null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

const USER_SORTS = {
  newest: `u."createdAt" DESC`,
  oldest: `u."createdAt" ASC`,
  name: `LOWER(u."firstName") ASC, LOWER(COALESCE(u."lastName", '')) ASC`,
  email: `LOWER(u."email") ASC`,
  signatures: `"signatureCount" DESC, u."createdAt" DESC`,
  lastActive: `"lastActiveAt" DESC NULLS LAST`,
};

async function assertUserExists(id) {
  const res = await query(`SELECT "id", "email", "firstName", "isActive" FROM "User" WHERE "id" = $1 LIMIT 1`, [id]);
  if (!res.rows[0]) throw new NotFoundError("User not found", "USER_NOT_FOUND");
  return res.rows[0];
}

function assertNotProtected(target, adminUser, verb) {
  if (target.id === adminUser.id) {
    throw new ForbiddenError(`You cannot ${verb} your own account from the admin panel`, "ADMIN_SELF_ACTION");
  }
  if (getEnvSuperAdmins().has(String(target.email).toLowerCase())) {
    throw new ForbiddenError(`Super admin accounts cannot be ${verb === "delete" ? "deleted" : "suspended"}`, "ADMIN_PROTECTED_ACCOUNT");
  }
}

const adminService = {
  // ─── DASHBOARD ───────────────────────────────────────────────────────────────
  async getDashboardStats() {
    await ensureAdminTables();

    const [
      totalUsers,
      activeUsers30d,
      activeUsers7d,
      newUsers7d,
      newUsersPrev7d,
      verifiedUsers,
      suspendedUsers,
      proUsers,
      totalSignatures,
      newSignatures7d,
      totalTeams,
      teamMembers,
      connections,
      workspaceDomains,
      blogStats,
      userSeriesRows,
      signatureSeriesRows,
      templateUsage,
      recentUsers,
      recentAdminActivity,
      unreadInbox,
    ] = await Promise.all([
      safeCount(`SELECT COUNT(*)::int AS count FROM "User"`),
      safeCount(`SELECT COUNT(DISTINCT "userId")::int AS count FROM "Session" WHERE "createdAt" >= NOW() - INTERVAL '30 days'`),
      safeCount(`SELECT COUNT(DISTINCT "userId")::int AS count FROM "Session" WHERE "createdAt" >= NOW() - INTERVAL '7 days'`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "User" WHERE "createdAt" >= NOW() - INTERVAL '7 days'`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "User" WHERE "createdAt" >= NOW() - INTERVAL '14 days' AND "createdAt" < NOW() - INTERVAL '7 days'`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "User" WHERE "isVerified" = true`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "User" WHERE "isActive" = false`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "User" u WHERE ${IS_PRO_SQL}`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "Signature"`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "Signature" WHERE "createdAt" >= NOW() - INTERVAL '7 days'`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "Team"`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "TeamMember"`),
      safeRows(`SELECT "provider", COUNT(*)::int AS count FROM "EmailConnection" GROUP BY "provider"`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "WorkspaceDomain"`),
      safeRows(`SELECT "status", COUNT(*)::int AS count FROM "BlogPost" GROUP BY "status"`),
      safeRows(
        `SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC')::date AS day, COUNT(*)::int AS count
         FROM "User" WHERE "createdAt" >= NOW() - INTERVAL '30 days' GROUP BY 1`
      ),
      safeRows(
        `SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC')::date AS day, COUNT(*)::int AS count
         FROM "Signature" WHERE "createdAt" >= NOW() - INTERVAL '30 days' GROUP BY 1`
      ),
      safeRows(
        `SELECT "templateId", COUNT(*)::int AS count FROM "Signature"
         GROUP BY "templateId" ORDER BY count DESC LIMIT 6`
      ),
      safeRows(
        `SELECT u."id", u."email", u."firstName", u."lastName", u."avatarUrl", u."isActive", u."isVerified",
                u."proTrialUntil", u."createdAt"
         FROM "User" u ORDER BY u."createdAt" DESC LIMIT 6`
      ),
      safeRows(`SELECT * FROM "AuditLog" ORDER BY "createdAt" DESC LIMIT 6`),
      safeCount(`SELECT COUNT(*)::int AS count FROM "ContactSubmission" WHERE "status" = 'new'`),
    ]);

    const providerCount = (p) => Number(connections.find((c) => c.provider === p)?.count || 0);
    const blogCount = (s) => Number(blogStats.find((b) => b.status === s)?.count || 0);

    return {
      overview: {
        totalUsers,
        activeUsers30d,
        activeUsers7d,
        newUsers7d,
        newUsersPrev7d,
        verifiedUsers,
        suspendedUsers,
        proUsers,
        freeUsers: Math.max(0, totalUsers - proUsers),
        totalSignatures,
        newSignatures7d,
        totalTeams,
        teamMembers,
        gmailConnections: providerCount("gmail"),
        zohoConnections: providerCount("zoho"),
        workspaceDomains,
        publishedPosts: blogCount("published"),
        draftPosts: blogCount("draft"),
        scheduledPosts: blogCount("scheduled"),
        unreadInbox,
      },
      charts: {
        userGrowth: buildDailySeries(userSeriesRows, 30),
        signatureGrowth: buildDailySeries(signatureSeriesRows, 30),
        planDistribution: [
          { name: "Free", value: Math.max(0, totalUsers - proUsers) },
          { name: "Pro", value: proUsers },
        ],
        integrationAdoption: [
          { name: "Gmail", count: providerCount("gmail") },
          { name: "Zoho Mail", count: providerCount("zoho") },
          { name: "Google Workspace", count: workspaceDomains },
        ],
        topTemplates: templateUsage.map((t) => ({ templateId: t.templateId, count: Number(t.count) })),
      },
      recentUsers: recentUsers.map(toUserSummary),
      recentAdminActivity,
    };
  },

  // ─── USERS ───────────────────────────────────────────────────────────────────
  async listUsers({ search = "", plan = "", status = "", verified = "", sort = "newest", page, limit } = {}) {
    const p = paginate(page, limit);
    const conditions = [];
    const params = [];

    const term = String(search || "").trim();
    if (term) {
      params.push(`%${term}%`);
      const i = params.length;
      conditions.push(
        `(u."email" ILIKE $${i} OR u."firstName" ILIKE $${i} OR u."lastName" ILIKE $${i} OR u."companyName" ILIKE $${i}
          OR (u."firstName" || ' ' || COALESCE(u."lastName", '')) ILIKE $${i})`
      );
    }
    if (plan === "pro") conditions.push(IS_PRO_SQL);
    if (plan === "free") conditions.push(`NOT ${IS_PRO_SQL}`);
    if (status === "active") conditions.push(`u."isActive" = true`);
    if (status === "suspended") conditions.push(`u."isActive" = false`);
    if (verified === "verified") conditions.push(`u."isVerified" = true`);
    if (verified === "unverified") conditions.push(`u."isVerified" = false`);

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const orderBy = USER_SORTS[sort] || USER_SORTS.newest;

    const countRes = await query(`SELECT COUNT(*)::int AS count FROM "User" u ${where}`, params);
    const total = Number(countRes.rows[0]?.count || 0);

    const rows = await query(
      `SELECT u."id", u."email", u."firstName", u."lastName", u."companyName", u."avatarUrl",
              u."isActive", u."isVerified", u."proTrialUntil", u."referralCount", u."createdAt", u."updatedAt",
              COALESCE(s.sig_count, 0)::int AS "signatureCount",
              se.last_active AS "lastActiveAt"
       FROM "User" u
       LEFT JOIN (SELECT "userId", COUNT(*)::int AS sig_count FROM "Signature" GROUP BY "userId") s ON s."userId" = u."id"
       LEFT JOIN (SELECT "userId", MAX("createdAt") AS last_active FROM "Session" GROUP BY "userId") se ON se."userId" = u."id"
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, p.limit, p.offset]
    );

    return pageResult(rows.rows.map(toUserSummary), total, p);
  },

  async getUserById(id) {
    const res = await query(
      `SELECT u."id", u."email", u."firstName", u."lastName", u."companyName", u."avatarUrl",
              u."isActive", u."isVerified", u."proTrialUntil", u."referralCount", u."referralCode",
              u."onboardingSeenAt", u."createdAt", u."updatedAt",
              (u."password" IS NOT NULL) AS "hasPassword",
              (SELECT COUNT(*)::int FROM "Signature" s WHERE s."userId" = u."id") AS "signatureCount",
              (SELECT MAX("createdAt") FROM "Session" se WHERE se."userId" = u."id") AS "lastActiveAt"
       FROM "User" u WHERE u."id" = $1 LIMIT 1`,
      [id]
    );
    const row = res.rows[0];
    if (!row) throw new NotFoundError("User not found", "USER_NOT_FOUND");

    const [signatures, team, connections, workspace, sessions, oauth, history] = await Promise.all([
      safeRows(
        `SELECT "id", "name", "templateId", "createdAt", "updatedAt" FROM "Signature"
         WHERE "userId" = $1 ORDER BY "updatedAt" DESC LIMIT 50`,
        [id]
      ),
      safeRows(
        `SELECT t."id", t."name", t."kind", t."templateId", t."memberLimit", t."createdAt",
                (SELECT COUNT(*)::int FROM "TeamMember" m WHERE m."teamId" = t."id") AS "memberCount"
         FROM "Team" t WHERE t."ownerId" = $1 LIMIT 1`,
        [id]
      ),
      safeRows(
        `SELECT "id", "provider", "accountEmail", "lastPushedAt", "createdAt" FROM "EmailConnection"
         WHERE "userId" = $1 ORDER BY "createdAt" DESC`,
        [id]
      ),
      safeRows(
        `SELECT "domain", "adminEmail", "dnsVerifiedAt", "lastPushedAt", "createdAt" FROM "WorkspaceDomain" WHERE "userId" = $1 LIMIT 1`,
        [id]
      ),
      safeRows(
        `SELECT "id", "deviceName", "userAgent", "ipAddress", "createdAt", "expiresAt", "revokedAt" FROM "Session"
         WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 10`,
        [id]
      ),
      safeRows(`SELECT "provider", "createdAt" FROM "OAuthAccount" WHERE "userId" = $1`, [id]),
      safeRows(
        `SELECT "id", "action", "actorEmail", "metadata", "createdAt" FROM "AuditLog"
         WHERE "targetType" = 'User' AND "targetId" = $1 ORDER BY "createdAt" DESC LIMIT 20`,
        [id]
      ),
    ]);

    const now = Date.now();
    return {
      ...toUserSummary(row),
      referralCode: row.referralCode || null,
      onboardingSeenAt: row.onboardingSeenAt || null,
      hasPassword: Boolean(row.hasPassword),
      loginMethods: [...(row.hasPassword ? ["password"] : []), ...oauth.map((o) => o.provider)],
      signatures,
      team: team[0] || null,
      connections,
      workspace: workspace[0] || null,
      sessions: sessions.map((s) => ({
        ...s,
        isActive: !s.revokedAt && new Date(s.expiresAt).getTime() > now,
      })),
      activeSessionCount: sessions.filter((s) => !s.revokedAt && new Date(s.expiresAt).getTime() > now).length,
      history,
    };
  },

  async updateUser(id, body, adminUser, ip) {
    await assertUserExists(id);
    const sets = [];
    const params = [];
    const changed = {};
    for (const field of ["firstName", "lastName", "companyName"]) {
      if (body[field] !== undefined) {
        const value = body[field] === null ? null : String(body[field]).trim();
        params.push(field === "firstName" ? value : value || null);
        sets.push(`"${field}" = $${params.length}`);
        changed[field] = value;
      }
    }
    if (sets.length > 0) {
      params.push(id);
      await query(`UPDATE "User" SET ${sets.join(", ")}, "updatedAt" = NOW() WHERE "id" = $${params.length}`, params);
      await recordAuditLog({ adminUser, action: "user.update", targetType: "User", targetId: id, metadata: changed, ip });
    }
    return this.getUserById(id);
  },

  async performUserAction(id, { action, days }, adminUser, ip) {
    const target = await assertUserExists(id);
    let metadata = { email: target.email };

    switch (action) {
      case "suspend": {
        assertNotProtected(target, adminUser, "suspend");
        await query(`UPDATE "User" SET "isActive" = false, "updatedAt" = NOW() WHERE "id" = $1`, [id]);
        // Kill every live session so the suspension takes effect immediately.
        await query(`UPDATE "Session" SET "revokedAt" = NOW() WHERE "userId" = $1 AND "revokedAt" IS NULL`, [id]);
        break;
      }
      case "activate":
        await query(`UPDATE "User" SET "isActive" = true, "updatedAt" = NOW() WHERE "id" = $1`, [id]);
        break;
      case "verify-email":
        await query(`UPDATE "User" SET "isVerified" = true, "updatedAt" = NOW() WHERE "id" = $1`, [id]);
        break;
      case "grant-pro": {
        const n = Math.floor(Number(days));
        if (!Number.isFinite(n) || n < 1 || n > 3650) {
          throw new BadRequestError("Days must be a whole number between 1 and 3650");
        }
        await query(
          `UPDATE "User" SET "proTrialUntil" = (
             CASE WHEN "proTrialUntil" IS NOT NULL AND "proTrialUntil" > NOW()
                  THEN "proTrialUntil" + ($1 || ' days')::interval
                  ELSE NOW() + ($1 || ' days')::interval END
           ), "updatedAt" = NOW() WHERE "id" = $2`,
          [String(n), id]
        );
        metadata = { ...metadata, days: n };
        break;
      }
      case "revoke-pro":
        await query(`UPDATE "User" SET "proTrialUntil" = NULL, "updatedAt" = NOW() WHERE "id" = $1`, [id]);
        break;
      case "revoke-sessions": {
        const res = await query(
          `UPDATE "Session" SET "revokedAt" = NOW() WHERE "userId" = $1 AND "revokedAt" IS NULL RETURNING "id"`,
          [id]
        );
        metadata = { ...metadata, revoked: res.rowCount };
        break;
      }
      default:
        throw new BadRequestError("Unknown user action");
    }

    await recordAuditLog({ adminUser, action: `user.${action}`, targetType: "User", targetId: id, metadata, ip });
    return this.getUserById(id);
  },

  async deleteUser(id, adminUser, ip) {
    const target = await assertUserExists(id);
    assertNotProtected(target, adminUser, "delete");

    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM "TeamMember" WHERE "teamId" IN (SELECT "id" FROM "Team" WHERE "ownerId" = $1)`, [id]);
      await client.query(`DELETE FROM "Team" WHERE "ownerId" = $1`, [id]);
      await client.query(`DELETE FROM "Signature" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "UserSettings" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "EmailConnection" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "WorkspaceDomain" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "OAuthAccount" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "OAuthLoginCode" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "PasswordResetToken" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "EmailVerificationToken" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "Session" WHERE "userId" = $1`, [id]);
      await client.query(`DELETE FROM "User" WHERE "id" = $1`, [id]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    await recordAuditLog({
      adminUser,
      action: "user.delete",
      targetType: "User",
      targetId: id,
      metadata: { email: target.email, firstName: target.firstName },
      ip,
    });
    return { deleted: true, id };
  },

  // ─── SIGNATURES ──────────────────────────────────────────────────────────────
  async listSignatures({ search = "", templateId = "", sort = "newest", page, limit } = {}) {
    const p = paginate(page, limit);
    const params = [];
    const conds = [];
    const term = String(search || "").trim();
    if (term) {
      params.push(`%${term}%`);
      conds.push(`(s."name" ILIKE $${params.length} OR u."email" ILIKE $${params.length} OR s."templateId" ILIKE $${params.length})`);
    }
    if (templateId) {
      params.push(templateId);
      conds.push(`s."templateId" = $${params.length}`);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const orderBy = sort === "oldest" ? `s."createdAt" ASC` : sort === "updated" ? `s."updatedAt" DESC` : `s."createdAt" DESC`;

    const countRes = await query(
      `SELECT COUNT(*)::int AS count FROM "Signature" s LEFT JOIN "User" u ON u."id" = s."userId" ${where}`,
      params
    );
    const total = Number(countRes.rows[0]?.count || 0);
    const rows = await query(
      `SELECT s."id", s."name", s."templateId", s."createdAt", s."updatedAt",
              u."id" AS "ownerId", u."email" AS "ownerEmail", u."firstName" AS "ownerFirstName", u."lastName" AS "ownerLastName"
       FROM "Signature" s
       LEFT JOIN "User" u ON u."id" = s."userId"
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, p.limit, p.offset]
    );

    const items = rows.rows.map((r) => ({
      id: r.id,
      name: r.name,
      templateId: r.templateId,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      user: { id: r.ownerId, email: r.ownerEmail, firstName: r.ownerFirstName, lastName: r.ownerLastName },
    }));
    return pageResult(items, total, p);
  },

  async getSignature(id) {
    const res = await query(
      `SELECT s."id", s."name", s."templateId", s."templateVersion", s."data", s."createdAt", s."updatedAt",
              u."id" AS "ownerId", u."email" AS "ownerEmail", u."firstName" AS "ownerFirstName", u."lastName" AS "ownerLastName"
       FROM "Signature" s LEFT JOIN "User" u ON u."id" = s."userId" WHERE s."id" = $1 LIMIT 1`,
      [id]
    );
    const r = res.rows[0];
    if (!r) throw new NotFoundError("Signature not found", "SIGNATURE_NOT_FOUND");
    return {
      id: r.id,
      name: r.name,
      templateId: r.templateId,
      templateVersion: r.templateVersion,
      data: r.data,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      user: { id: r.ownerId, email: r.ownerEmail, firstName: r.ownerFirstName, lastName: r.ownerLastName },
    };
  },

  async getTemplateUsage() {
    const rows = await safeRows(`SELECT "templateId", COUNT(*)::int AS count FROM "Signature" GROUP BY "templateId"`);
    return Object.fromEntries(rows.map((r) => [r.templateId, Number(r.count)]));
  },

  async deleteSignature(id, adminUser, ip) {
    const res = await query(`DELETE FROM "Signature" WHERE "id" = $1 RETURNING "id", "name", "userId"`, [id]);
    if (!res.rows[0]) throw new NotFoundError("Signature not found", "SIGNATURE_NOT_FOUND");
    await recordAuditLog({
      adminUser,
      action: "signature.delete",
      targetType: "Signature",
      targetId: id,
      metadata: { name: res.rows[0].name, userId: res.rows[0].userId },
      ip,
    });
    return { deleted: true, id };
  },

  // ─── TEAMS ───────────────────────────────────────────────────────────────────
  async listTeams({ search = "", page, limit } = {}) {
    const p = paginate(page, limit);
    const params = [];
    let where = "";
    const term = String(search || "").trim();
    if (term) {
      params.push(`%${term}%`);
      where = `WHERE (t."name" ILIKE $1 OR u."email" ILIKE $1)`;
    }
    const countRes = await query(
      `SELECT COUNT(*)::int AS count FROM "Team" t LEFT JOIN "User" u ON u."id" = t."ownerId" ${where}`,
      params
    );
    const total = Number(countRes.rows[0]?.count || 0);
    const rows = await query(
      `SELECT t."id", t."name", t."kind", t."templateId", t."memberLimit", t."createdAt", t."updatedAt",
              u."id" AS "ownerId", u."email" AS "ownerEmail", u."firstName" AS "ownerFirstName", u."lastName" AS "ownerLastName",
              COALESCE(m.total, 0)::int AS "memberCount", COALESCE(m.accepted, 0)::int AS "acceptedCount"
       FROM "Team" t
       LEFT JOIN "User" u ON u."id" = t."ownerId"
       LEFT JOIN (
         SELECT "teamId", COUNT(*)::int AS total, COUNT(*) FILTER (WHERE "acceptedAt" IS NOT NULL)::int AS accepted
         FROM "TeamMember" GROUP BY "teamId"
       ) m ON m."teamId" = t."id"
       ${where}
       ORDER BY t."createdAt" DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, p.limit, p.offset]
    );
    const items = rows.rows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      templateId: r.templateId,
      memberLimit: r.memberLimit,
      memberCount: r.memberCount,
      acceptedCount: r.acceptedCount,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      owner: { id: r.ownerId, email: r.ownerEmail, firstName: r.ownerFirstName, lastName: r.ownerLastName },
    }));
    return pageResult(items, total, p);
  },

  async getTeam(id) {
    const res = await query(
      `SELECT t."id", t."name", t."kind", t."templateId", t."memberLimit", t."createdAt", t."updatedAt",
              u."id" AS "ownerId", u."email" AS "ownerEmail", u."firstName" AS "ownerFirstName", u."lastName" AS "ownerLastName"
       FROM "Team" t LEFT JOIN "User" u ON u."id" = t."ownerId" WHERE t."id" = $1 LIMIT 1`,
      [id]
    );
    const r = res.rows[0];
    if (!r) throw new NotFoundError("Team not found", "TEAM_NOT_FOUND");
    const members = await query(
      `SELECT "id", "name", "email", "jobTitle", "status", "sentAt", "acceptedAt", "sendCount", "createdAt"
       FROM "TeamMember" WHERE "teamId" = $1 ORDER BY "createdAt" ASC`,
      [id]
    );
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      templateId: r.templateId,
      memberLimit: r.memberLimit,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      owner: { id: r.ownerId, email: r.ownerEmail, firstName: r.ownerFirstName, lastName: r.ownerLastName },
      members: members.rows,
    };
  },

  async updateTeam(id, { memberLimit }, adminUser, ip) {
    const n = Math.floor(Number(memberLimit));
    if (!Number.isFinite(n) || n < 1 || n > 1000) {
      throw new BadRequestError("Member limit must be a whole number between 1 and 1000");
    }
    const res = await query(
      `UPDATE "Team" SET "memberLimit" = $1, "updatedAt" = NOW() WHERE "id" = $2 RETURNING "id"`,
      [n, id]
    );
    if (!res.rows[0]) throw new NotFoundError("Team not found", "TEAM_NOT_FOUND");
    await recordAuditLog({ adminUser, action: "team.update", targetType: "Team", targetId: id, metadata: { memberLimit: n }, ip });
    return this.getTeam(id);
  },

  async deleteTeam(id, adminUser, ip) {
    const client = await getPool().connect();
    let name = null;
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM "TeamMember" WHERE "teamId" = $1`, [id]);
      const res = await client.query(`DELETE FROM "Team" WHERE "id" = $1 RETURNING "name"`, [id]);
      if (!res.rows[0]) throw new NotFoundError("Team not found", "TEAM_NOT_FOUND");
      name = res.rows[0].name;
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await recordAuditLog({ adminUser, action: "team.delete", targetType: "Team", targetId: id, metadata: { name }, ip });
    return { deleted: true, id };
  },

  // ─── INTEGRATIONS ────────────────────────────────────────────────────────────
  async listIntegrations({ provider = "", search = "", page, limit } = {}) {
    const p = paginate(page, limit);
    const params = [];
    const conds = [];
    if (provider) {
      params.push(provider);
      conds.push(`c."provider" = $${params.length}`);
    }
    const term = String(search || "").trim();
    if (term) {
      params.push(`%${term}%`);
      conds.push(`(c."accountEmail" ILIKE $${params.length} OR u."email" ILIKE $${params.length})`);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const countRes = await query(
      `SELECT COUNT(*)::int AS count FROM "EmailConnection" c LEFT JOIN "User" u ON u."id" = c."userId" ${where}`,
      params
    );
    const total = Number(countRes.rows[0]?.count || 0);
    const rows = await query(
      `SELECT c."id", c."provider", c."accountEmail", c."lastPushedAt", c."createdAt",
              u."id" AS "ownerId", u."email" AS "ownerEmail", u."firstName" AS "ownerFirstName", u."lastName" AS "ownerLastName"
       FROM "EmailConnection" c LEFT JOIN "User" u ON u."id" = c."userId"
       ${where}
       ORDER BY c."createdAt" DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, p.limit, p.offset]
    );
    const items = rows.rows.map((r) => ({
      id: r.id,
      provider: r.provider,
      accountEmail: r.accountEmail,
      lastPushedAt: r.lastPushedAt,
      createdAt: r.createdAt,
      user: { id: r.ownerId, email: r.ownerEmail, firstName: r.ownerFirstName, lastName: r.ownerLastName },
    }));

    const workspaces = await safeRows(
      `SELECT w."domain", w."adminEmail", w."dnsVerifiedAt", w."lastPushedAt", w."createdAt",
              u."id" AS "ownerId", u."email" AS "ownerEmail"
       FROM "WorkspaceDomain" w LEFT JOIN "User" u ON u."id" = w."userId"
       ORDER BY w."createdAt" DESC LIMIT 100`
    );

    return { ...pageResult(items, total, p), workspaces };
  },

  async deleteIntegration(id, adminUser, ip) {
    const res = await query(
      `DELETE FROM "EmailConnection" WHERE "id" = $1 RETURNING "provider", "accountEmail", "userId"`,
      [id]
    );
    if (!res.rows[0]) throw new NotFoundError("Connection not found", "CONNECTION_NOT_FOUND");
    await recordAuditLog({
      adminUser,
      action: "integration.disconnect",
      targetType: "EmailConnection",
      targetId: id,
      metadata: res.rows[0],
      ip,
    });
    return { deleted: true, id };
  },

  // ─── PLATFORM ACTIVITY FEED ─────────────────────────────────────────────────
  /**
   * Derived, read-only feed of platform events built from existing tables.
   */
  async listPlatformActivity({ type = "", search = "", page, limit } = {}) {
    const p = paginate(page, limit, { defaultLimit: 30 });
    const sources = {
      "user.signup": `SELECT 'user.signup' AS type, u."id" AS "targetId", u."id" AS "userId", u."email" AS "userEmail",
                        (u."firstName" || ' ' || COALESCE(u."lastName", '')) AS detail, u."createdAt" AS "createdAt"
                      FROM "User" u`,
      "signature.create": `SELECT 'signature.create' AS type, s."id" AS "targetId", u."id" AS "userId", u."email" AS "userEmail",
                             s."name" AS detail, s."createdAt" AS "createdAt"
                           FROM "Signature" s LEFT JOIN "User" u ON u."id" = s."userId"`,
      "team.create": `SELECT 'team.create' AS type, t."id" AS "targetId", u."id" AS "userId", u."email" AS "userEmail",
                        t."name" AS detail, t."createdAt" AS "createdAt"
                      FROM "Team" t LEFT JOIN "User" u ON u."id" = t."ownerId"`,
      "integration.connect": `SELECT 'integration.connect' AS type, c."id" AS "targetId", u."id" AS "userId", u."email" AS "userEmail",
                                (c."provider" || ': ' || c."accountEmail") AS detail, c."createdAt" AS "createdAt"
                              FROM "EmailConnection" c LEFT JOIN "User" u ON u."id" = c."userId"`,
      "contact.submit": `SELECT 'contact.submit' AS type, cs."id" AS "targetId", NULL::text AS "userId", cs."email" AS "userEmail",
                           (cs."name" || COALESCE(' · ' || cs."about", '')) AS detail, cs."createdAt" AS "createdAt"
                         FROM "ContactSubmission" cs`,
    };
    await ensureAdminTables();
    const selected = sources[type] ? [sources[type]] : Object.values(sources);
    const union = selected.join(" UNION ALL ");
    const params = [];
    let where = "";
    const term = String(search || "").trim();
    if (term) {
      params.push(`%${term}%`);
      where = `WHERE (feed."userEmail" ILIKE $1 OR feed.detail ILIKE $1)`;
    }
    const countRes = await query(`SELECT COUNT(*)::int AS count FROM (${union}) feed ${where}`, params);
    const total = Number(countRes.rows[0]?.count || 0);
    const rows = await query(
      `SELECT * FROM (${union}) feed ${where} ORDER BY feed."createdAt" DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, p.limit, p.offset]
    );
    return pageResult(rows.rows, total, p);
  },
};

module.exports = adminService;
