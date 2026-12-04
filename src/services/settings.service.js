/**
 * Platform settings managed from the Admin Panel (System Settings).
 *
 * Every setting is declared in SETTINGS_REGISTRY with a Zod schema and a default, so:
 *  - unknown keys are rejected,
 *  - values are validated before they are saved,
 *  - the rest of the backend reads typed values through `getSetting(key)` (cached for a short TTL).
 */
const { z } = require("zod");
const { randomUUID } = require("crypto");
const { query, ensureAdminTables } = require("./admin/db");
const { BadRequestError } = require("../utils/errors");

const httpUrlOrPath = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || v.startsWith("/") || /^https:\/\/[^\s]+$/i.test(v), {
    message: "Link must be a site path (/pricing) or an https:// URL",
  });

const categoryList = z
  .array(z.string().trim().min(1, "Category names cannot be empty").max(60, "Category names must be 60 characters or fewer"))
  .min(1, "Add at least one category")
  .max(30, "A maximum of 30 categories is allowed")
  .refine((arr) => new Set(arr.map((c) => c.toLowerCase())).size === arr.length, {
    message: "Category names must be unique",
  });

const SETTINGS_REGISTRY = {
  "auth.signupsEnabled": {
    group: "Access",
    label: "Allow new sign-ups",
    description: "When off, new accounts cannot be created with email/password or Google/GitHub sign-in. Existing users can still log in.",
    type: "boolean",
    schema: z.boolean(),
    default: () => true,
    public: true,
  },
  "limits.signaturesPerUser": {
    group: "Plan limits",
    label: "Free plan signature limit",
    description: "Maximum number of signatures a Free user can create.",
    type: "number",
    schema: z.number().int("Must be a whole number").min(1, "Must be at least 1").max(100, "Must be 100 or less"),
    default: () => Number(process.env.SIGNATURE_LIMIT_PER_USER || 3),
  },
  "limits.teamMembersFree": {
    group: "Plan limits",
    label: "Free plan team member limit",
    description: "Default number of team members a Free team can hold.",
    type: "number",
    schema: z.number().int("Must be a whole number").min(1, "Must be at least 1").max(500, "Must be 500 or less"),
    default: () => Number(process.env.TEAM_MEMBER_LIMIT_FREE || 3),
  },
  "site.announcement": {
    group: "Website",
    label: "Announcement banner",
    description: "A banner shown at the top of every marketing page.",
    type: "announcement",
    schema: z.object({
      enabled: z.boolean(),
      message: z.string().trim().max(180, "Message must be 180 characters or fewer"),
      linkLabel: z.string().trim().max(40, "Link label must be 40 characters or fewer").default(""),
      linkUrl: httpUrlOrPath.default(""),
      tone: z.enum(["brand", "info", "warning", "success"]).default("brand"),
    }).refine((v) => !v.enabled || v.message.length > 0, {
      message: "A message is required when the banner is enabled",
      path: ["message"],
    }),
    default: () => ({ enabled: false, message: "", linkLabel: "", linkUrl: "", tone: "brand" }),
    public: true,
  },
  "blog.categories": {
    group: "Content",
    label: "Blog categories",
    description: "Categories available when writing blog posts. Also used as filters on the public blog.",
    type: "list",
    schema: categoryList,
    default: () => ["Signature design", "Brand consistency", "HTML & compatibility", "Team workflows", "Email marketing"],
    public: true,
  },
  "template.categories": {
    group: "Content",
    label: "Template categories",
    description: "Categories used to group signature templates in the gallery.",
    type: "list",
    schema: categoryList,
    default: () => ["Minimal", "Corporate", "Creative", "Bold"],
    public: true,
  },
  // Built-in (code) blog posts that were imported into the CMS. The website stops using the
  // built-in copy of these slugs, so the Admin Panel fully controls them (edit/unpublish/delete).
  // Managed by the blog import action, not shown on the settings screen.
  "blog.importedBuiltinSlugs": {
    group: "Content",
    label: "Imported built-in blog posts",
    description: "Built-in blog posts now managed in the Admin Panel.",
    type: "list",
    schema: z.array(z.string().trim().min(1).max(160)).max(1000),
    default: () => [],
    public: true,
    hidden: true,
  },
  "admin.notifyOnSignup": {
    group: "Notifications",
    label: "Notify admins about new sign-ups",
    description: "Create an admin notification each time a new account is registered.",
    type: "boolean",
    schema: z.boolean(),
    default: () => true,
  },
};

const CACHE_TTL_MS = 30 * 1000;
const cache = new Map(); // key -> { value, expiresAt }

function getDefinition(key) {
  const def = SETTINGS_REGISTRY[key];
  if (!def) throw new BadRequestError(`Unknown setting "${key}"`, "UNKNOWN_SETTING");
  return def;
}

function coerce(def, raw) {
  const parsed = def.schema.safeParse(raw);
  return parsed.success ? parsed.data : def.default();
}

async function loadAll() {
  await ensureAdminTables();
  const res = await query(`SELECT "key", "value", "updatedBy", "updatedAt" FROM "SystemSetting"`);
  const map = new Map();
  for (const row of res.rows) map.set(row.key, row);
  return map;
}

/**
 * Read a setting value (validated, falls back to default). Never throws on DB errors.
 */
async function getSetting(key) {
  const def = getDefinition(key);
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  let value = def.default();
  try {
    await ensureAdminTables();
    const res = await query(`SELECT "value" FROM "SystemSetting" WHERE "key" = $1 LIMIT 1`, [key]);
    if (res.rows[0]) value = coerce(def, res.rows[0].value);
  } catch (err) {
    console.warn(`[Settings] Failed to read "${key}", using default:`, err.message || err);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  return value;
}

async function listSettings() {
  const rows = await loadAll();
  return Object.entries(SETTINGS_REGISTRY)
    .filter(([, def]) => !def.hidden)
    .map(([key, def]) => {
    const row = rows.get(key);
    return {
      key,
      group: def.group,
      label: def.label,
      description: def.description,
      type: def.type,
      value: row ? coerce(def, row.value) : def.default(),
      defaultValue: def.default(),
      isDefault: !row,
      updatedBy: row?.updatedBy || null,
      updatedAt: row?.updatedAt || null,
    };
  });
}

async function updateSetting(key, rawValue, adminEmail) {
  const def = getDefinition(key);
  const parsed = def.schema.safeParse(rawValue);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BadRequestError(issue?.message || "Invalid setting value");
  }
  await ensureAdminTables();
  await query(
    `INSERT INTO "SystemSetting" ("id", "key", "value", "description", "updatedBy")
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ("key") DO UPDATE SET
       "value" = EXCLUDED."value",
       "updatedBy" = EXCLUDED."updatedBy",
       "updatedAt" = NOW()`,
    [randomUUID(), key, JSON.stringify(parsed.data), def.description, adminEmail || null]
  );
  cache.delete(key);
  return { key, value: parsed.data };
}

async function resetSetting(key) {
  getDefinition(key);
  await ensureAdminTables();
  await query(`DELETE FROM "SystemSetting" WHERE "key" = $1`, [key]);
  cache.delete(key);
  return { key, value: SETTINGS_REGISTRY[key].default() };
}

/**
 * Settings that the public website is allowed to read.
 */
async function getPublicSettings() {
  const out = {};
  for (const [key, def] of Object.entries(SETTINGS_REGISTRY)) {
    if (def.public) out[key] = await getSetting(key);
  }
  return out;
}

module.exports = {
  SETTINGS_REGISTRY,
  getSetting,
  listSettings,
  updateSetting,
  resetSetting,
  getPublicSettings,
};
