const prisma = require("../config/prisma");

function getAdminEmails() {
  return new Set(
    String(process.env.ADMIN_EMAILS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Requires an authenticated user with admin privileges
 * (either `user.role` in ["admin", "superadmin"] or email listed in `ADMIN_EMAILS`).
 */
async function requireAdmin(req, res, next) {
  try {
    const userId = req.user?.userId || req.user?.sub;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
      },
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "User not found",
      });
    }

    const adminEmails = getAdminEmails();
    const role = String(user.role || req.user?.role || "").toLowerCase();
    const isAdmin =
      role === "admin" ||
      role === "superadmin" ||
      adminEmails.has(String(user.email || "").toLowerCase());

    if (!isAdmin) {
      return res.status(403).json({
        success: false,
        message: "Admin access required",
        code: "ADMIN_FORBIDDEN",
      });
    }

    req.adminUser = user;
    next();
  } catch (error) {
    next(error);
  }
}

module.exports = {
  requireAdmin,
};
