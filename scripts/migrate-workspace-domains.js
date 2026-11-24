/**
 * Creates the "WorkspaceDomain" table used by the Google Workspace team push.
 * Safe to run more than once (every statement is idempotent).
 *
 * Usage (from the backend folder, with DATABASE_URL set in .env):
 *   node scripts/migrate-workspace-domains.js
 */
require("dotenv").config();
const { Pool } = require("pg");

const statements = [
  `CREATE TABLE IF NOT EXISTS "public"."WorkspaceDomain" (
    "id" text NOT NULL,
    "userId" text NOT NULL,
    "domain" text NOT NULL,
    "adminEmail" text NOT NULL,
    "verifyToken" text NOT NULL,
    "dnsVerifiedAt" timestamptz,
    "delegationCheckedAt" timestamptz,
    "lastPushedAt" timestamptz,
    "createdAt" timestamptz DEFAULT (now()) NOT NULL,
    "updatedAt" timestamptz DEFAULT (now()) NOT NULL,
    PRIMARY KEY ("id")
  )`,
  `DO $$ BEGIN
    ALTER TABLE "public"."WorkspaceDomain"
      ADD CONSTRAINT "WorkspaceDomain_userId_key" UNIQUE ("userId");
  EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
  END $$`,
  `DO $$ BEGIN
    ALTER TABLE "public"."WorkspaceDomain"
      ADD CONSTRAINT "WorkspaceDomain_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "public"."User" ("id") ON DELETE CASCADE;
  EXCEPTION WHEN duplicate_object THEN NULL;
  END $$`,
  // A domain can be verified by only one account at a time
  `CREATE UNIQUE INDEX IF NOT EXISTS "WorkspaceDomain_verified_domain_key"
     ON "public"."WorkspaceDomain" ("domain") WHERE "dnsVerifiedAt" IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS "WorkspaceDomain_domain_idx" ON "public"."WorkspaceDomain" ("domain")`,
];

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set. Add it to .env first.");
    process.exit(1);
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    for (const sql of statements) {
      await pool.query(sql);
    }
    console.log("WorkspaceDomain table is ready.");
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Migration failed:", error.message);
  process.exit(1);
});
