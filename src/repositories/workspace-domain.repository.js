const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const COLUMNS = `"id", "userId", "domain", "adminEmail", "verifyToken", "dnsVerifiedAt", "delegationCheckedAt", "lastPushedAt", "createdAt", "updatedAt"`;

/**
 * One Google Workspace domain claim per team owner. A claim becomes usable once the owner proves
 * control of the domain with a DNS TXT record. Only one account can hold a verified claim per domain.
 */
const workspaceDomainRepository = {
  async findByUser(userId) {
    const res = await pool.query(`SELECT ${COLUMNS} FROM "WorkspaceDomain" WHERE "userId" = $1`, [userId]);
    return res.rows[0] || null;
  },

  /** Creates the claim, or replaces it when the owner changes domain or admin. Same domain keeps its token. */
  async upsertClaim({ userId, domain, adminEmail, verifyToken }) {
    const existing = await this.findByUser(userId);
    if (existing && existing.domain === domain) {
      const res = await pool.query(
        `UPDATE "WorkspaceDomain"
         SET "adminEmail" = $2, "delegationCheckedAt" = CASE WHEN "adminEmail" = $2 THEN "delegationCheckedAt" ELSE NULL END, "updatedAt" = NOW()
         WHERE "userId" = $1
         RETURNING ${COLUMNS}`,
        [userId, adminEmail]
      );
      return res.rows[0];
    }
    const res = await pool.query(
      `INSERT INTO "WorkspaceDomain" ("id", "userId", "domain", "adminEmail", "verifyToken", "createdAt", "updatedAt")
       VALUES (gen_random_uuid()::text, $1, $2, $3, $4, NOW(), NOW())
       ON CONFLICT ("userId")
       DO UPDATE SET "domain" = EXCLUDED."domain",
                     "adminEmail" = EXCLUDED."adminEmail",
                     "verifyToken" = EXCLUDED."verifyToken",
                     "dnsVerifiedAt" = NULL,
                     "delegationCheckedAt" = NULL,
                     "lastPushedAt" = NULL,
                     "updatedAt" = NOW()
       RETURNING ${COLUMNS}`,
      [userId, domain, adminEmail, verifyToken]
    );
    return res.rows[0];
  },

  /**
   * Marks the domain as proven for this user. The latest successful DNS proof wins, so any other
   * account's claim on the same domain is removed.
   */
  async markDnsVerified(userId, domain) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM "WorkspaceDomain" WHERE "domain" = $1 AND "userId" <> $2`, [domain, userId]);
      const res = await client.query(
        `UPDATE "WorkspaceDomain" SET "dnsVerifiedAt" = COALESCE("dnsVerifiedAt", NOW()), "updatedAt" = NOW()
         WHERE "userId" = $1 AND "domain" = $2
         RETURNING ${COLUMNS}`,
        [userId, domain]
      );
      await client.query("COMMIT");
      return res.rows[0] || null;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  async setDelegationChecked(userId, ok) {
    const res = await pool.query(
      `UPDATE "WorkspaceDomain" SET "delegationCheckedAt" = ${ok ? "NOW()" : "NULL"}, "updatedAt" = NOW()
       WHERE "userId" = $1 RETURNING ${COLUMNS}`,
      [userId]
    );
    return res.rows[0] || null;
  },

  async markPushed(userId) {
    const res = await pool.query(
      `UPDATE "WorkspaceDomain" SET "lastPushedAt" = NOW(), "updatedAt" = NOW() WHERE "userId" = $1 RETURNING ${COLUMNS}`,
      [userId]
    );
    return res.rows[0] || null;
  },

  async deleteByUser(userId) {
    const res = await pool.query(`DELETE FROM "WorkspaceDomain" WHERE "userId" = $1`, [userId]);
    return res.rowCount || 0;
  },
};

module.exports = workspaceDomainRepository;
