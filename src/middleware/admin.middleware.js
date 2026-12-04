const { query, ensureAdminTables } = require("../services/admin/db");

/**
 * Role-based access control for the Admin Panel.
 *
 *  - superadmin: every email listed in the ADMIN_EMAILS env var. Full access, including managing admins.
 *  - admin:      granted from the panel (AdminMember table). Everything except managing admin members.
 *  - editor:     granted from the panel. Content only (blog, templates, pages) plus dashboard & notifications.
 */
const ROLE_PERMISSIONS = {
  superadmin: ["*"],
  admin: [
    "dashboard.view",
    "users.view",
    "users.manage",
    "signatures.manage",
    "teams.manage",
    "integrations.manage",
    "content.manage",
    "logs.view",
    "settings.manage",
    "inbox.manage",
    "notifications.view",
    "notifications.send",
  ],
  editor: ["dashboard.view", "content.manage", "notifications.view"],
};

const ADMIN_ROLES = Object.keys(ROLE_PERMISSIONS);

function getEnvSuperAdmins() {
  return new Set(
    String(process.env.ADMIN_EMAILS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

function permissionsFor(role) {
  const perms = ROLE_PERMISSIONS[role] || [];
  if (!perms.includes("*")) return perms;
  const all = new Set(Object.values(ROLE_PERMISSIONS).flat());
  all.delete("*");
  all.add("admins.manage");
  return Array.from(all);
}

function hasPermission(adminUser, permission) {
  if (!adminUser) return false;
  if (adminUser.role === "superadmin") return true;
  return (ROLE_PERMISSIONS[adminUser.role] || []).includes(permission);
}

async function resolveAdminRole(email) {
  const normalized = String(email || "").toLowerCase();
  if (getEnvSuperAdmins().has(normalized)) return "superadmin";
  await ensureAdminTables();
  const res = await query(`SELECT "role" FROM "AdminMember" WHERE "email" = $1 LIMIT 1`, [normalized]);
  const role = res.rows[0]?.role;
  return ADMIN_ROLES.includes(role) ? role : null;
}

/**
 * Requires an authenticated, active user who holds an admin role.
 * Attaches `req.adminUser = { id, email, firstName, lastName, avatarUrl, role, permissions }`.
 */
async function requireAdmin(req, res, next) {
  try {
    const userId = req.user?.userId || req.user?.sub;
    if (!userId) {
      return res.status(401).json({ success: false, message: "Authentication required" });
    }

    const result = await query(
      `SELECT "id", "email", "firstName", "lastName", "avatarUrl", "isActive" FROM "User" WHERE "id" = $1 LIMIT 1`,
      [userId]
    );
    const user = result.rows[0];

    if (!user || user.isActive === false) {
      return res.status(401).json({ success: false, message: "User not found or inactive" });
    }

    const role = await resolveAdminRole(user.email);
    if (!role) {
      return res.status(403).json({
        success: false,
        message: "Admin access required",
        code: "ADMIN_FORBIDDEN",
      });
    }

    req.adminUser = {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      avatarUrl: user.avatarUrl,
      role,
      permissions: permissionsFor(role),
    };
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Route guard for a specific permission. Must run after `requireAdmin`.
 */
function requirePermission(permission) {
  return (req, res, next) => {
    if (hasPermission(req.adminUser, permission)) return next();
    return res.status(403).json({
      success: false,
      message: "Your admin role does not have access to this section",
      code: "ADMIN_PERMISSION_DENIED",
    });
  };
}

module.exports = {
  ROLE_PERMISSIONS,
  ADMIN_ROLES,
  getEnvSuperAdmins,
  hasPermission,
  permissionsFor,
  resolveAdminRole,
  requireAdmin,
  requirePermission,
};
