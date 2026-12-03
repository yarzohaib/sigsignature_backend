const prisma = require("../config/prisma");
const { NotFoundError, ValidationError } = require("../utils/errors");

function buildDailySeries(dates, days = 30) {
  const counts = new Map();
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() - i);
    counts.set(d.toISOString().slice(0, 10), 0);
  }
  for (const dt of dates) {
    if (!dt) continue;
    const key = new Date(dt).toISOString().slice(0, 10);
    if (counts.has(key)) {
      counts.set(key, counts.get(key) + 1);
    }
  }
  return Array.from(counts.entries()).map(([date, count]) => ({ date, count }));
}

const adminService = {
  async getDashboardStats() {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setUTCDate(thirtyDaysAgo.getUTCDate() - 30);

    const [
      totalUsers,
      proUsers,
      totalSignatures,
      totalTeams,
      gmailConnections,
      zohoConnections,
      workspaceClaims,
      recentUserDates,
      recentSignatureDates,
      recentUsers,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { plan: "pro" } }),
      prisma.signature.count(),
      prisma.team.count(),
      prisma.emailConnection.count({ where: { provider: "gmail" } }),
      prisma.emailConnection.count({ where: { provider: "zoho" } }),
      prisma.workspaceClaim.count(),
      prisma.user.findMany({
        where: { createdAt: { gte: thirtyDaysAgo } },
        select: { createdAt: true },
      }),
      prisma.signature.findMany({
        where: { createdAt: { gte: thirtyDaysAgo } },
        select: { createdAt: true },
      }),
      prisma.user.findMany({
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          plan: true,
          createdAt: true,
        },
      }),
    ]);

    return {
      overview: {
        totalUsers,
        proUsers,
        freeUsers: Math.max(0, totalUsers - proUsers),
        totalSignatures,
        totalTeams,
        gmailConnections,
        zohoConnections,
        workspaceClaims,
      },
      charts: {
        userGrowth: buildDailySeries(recentUserDates.map((u) => u.createdAt), 30),
        signatureGrowth: buildDailySeries(recentSignatureDates.map((s) => s.createdAt), 30),
        planDistribution: [
          { name: "Free", value: Math.max(0, totalUsers - proUsers) },
          { name: "Pro", value: proUsers },
        ],
        integrationAdoption: [
          { name: "Gmail", count: gmailConnections },
          { name: "Zoho Mail", count: zohoConnections },
          { name: "Google Workspace", count: workspaceClaims },
        ],
      },
      recentUsers,
    };
  },

  async listUsers({ search = "", plan = "", page = 1, limit = 20 }) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const where = {};

    if (search.trim()) {
      const q = search.trim();
      where.OR = [
        { email: { contains: q, mode: "insensitive" } },
        { firstName: { contains: q, mode: "insensitive" } },
        { lastName: { contains: q, mode: "insensitive" } },
      ];
    }
    if (plan === "free" || plan === "pro") {
      where.plan = plan;
    }

    const [items, total] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          companyName: true,
          plan: true,
          isEmailVerified: true,
          createdAt: true,
          _count: {
            select: { signatures: true },
          },
        },
      }),
      prisma.user.count({ where }),
    ]);

    return {
      items,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  },

  async getUserById(id) {
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        companyName: true,
        plan: true,
        isEmailVerified: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: { signatures: true },
        },
      },
    });
    if (!user) throw new NotFoundError("User not found", "USER_NOT_FOUND");
    return user;
  },

  async updateUser(id, { plan, firstName, lastName, companyName }) {
    const existing = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError("User not found", "USER_NOT_FOUND");

    const data = {};
    if (plan !== undefined) {
      if (plan !== "free" && plan !== "pro") {
        throw new ValidationError("Plan must be 'free' or 'pro'");
      }
      data.plan = plan;
    }
    if (firstName !== undefined) data.firstName = String(firstName).trim();
    if (lastName !== undefined) data.lastName = String(lastName).trim();
    if (companyName !== undefined) data.companyName = String(companyName).trim();

    return prisma.user.update({
      where: { id },
      data,
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        companyName: true,
        plan: true,
        isEmailVerified: true,
        createdAt: true,
      },
    });
  },

  async deleteUser(id) {
    const existing = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError("User not found", "USER_NOT_FOUND");
    await prisma.user.delete({ where: { id } });
    return { deleted: true, id };
  },

  async listSignatures({ search = "", page = 1, limit = 20 }) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const where = {};

    if (search.trim()) {
      const q = search.trim();
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { user: { email: { contains: q, mode: "insensitive" } } },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.signature.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        select: {
          id: true,
          name: true,
          templateId: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: { id: true, email: true, firstName: true, lastName: true },
          },
        },
      }),
      prisma.signature.count({ where }),
    ]);

    return {
      items,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  },

  async deleteSignature(id) {
    const existing = await prisma.signature.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError("Signature not found", "SIGNATURE_NOT_FOUND");
    await prisma.signature.delete({ where: { id } });
    return { deleted: true, id };
  },
};

module.exports = adminService;
