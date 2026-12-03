const prisma = require("../config/prisma");
const { NotFoundError, ValidationError } = require("../utils/errors");

function paginateQuery(page, limit) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  return { safePage, safeLimit, skip: (safePage - 1) * safeLimit };
}

async function recordAuditLog({ adminUser, action, targetType, targetId = null, metadata = null, ip = null }) {
  if (!adminUser?.id || !prisma.auditLog) return;
  try {
    await prisma.auditLog.create({
      data: {
        actorId: adminUser.id,
        actorEmail: adminUser.email || "unknown",
        action,
        targetType,
        targetId,
        metadata: metadata || undefined,
        ip,
      },
    });
  } catch {
    // Non-blocking audit log write
  }
}

const adminCmsService = {
  recordAuditLog,

  // ─── BLOG CMS ────────────────────────────────────────────────────────────────
  async listBlogs({ search = "", status = "", category = "", page = 1, limit = 20 }) {
    const { safePage, safeLimit, skip } = paginateQuery(page, limit);
    const where = {};
    if (search.trim()) {
      const q = search.trim();
      where.OR = [
        { title: { contains: q, mode: "insensitive" } },
        { slug: { contains: q, mode: "insensitive" } },
      ];
    }
    if (status) where.status = status;
    if (category) where.category = category;

    const [items, total] = await Promise.all([
      prisma.blogPost.findMany({ where, orderBy: { createdAt: "desc" }, skip, take: safeLimit }),
      prisma.blogPost.count({ where }),
    ]);
    return { items, pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit) } };
  },

  async getBlog(id) {
    const post = await prisma.blogPost.findUnique({ where: { id } });
    if (!post) throw new NotFoundError("Blog post not found", "BLOG_NOT_FOUND");
    return post;
  },

  async createBlog(body, adminUser, ip) {
    const { title, slug, content } = body || {};
    if (!title || !slug || !content) {
      throw new ValidationError("title, slug, and content are required");
    }
    const status = body.status || "draft";
    const post = await prisma.blogPost.create({
      data: {
        title: String(title).trim(),
        slug: String(slug).trim().toLowerCase(),
        description: String(body.description || "").trim(),
        content: String(content),
        category: String(body.category || "General").trim(),
        tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
        featuredImage: body.featuredImage || null,
        thumbnail: body.thumbnail || null,
        metaTitle: body.metaTitle || null,
        metaDescription: body.metaDescription || null,
        authorName: body.authorName || "Sig Signature Team",
        status,
        scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null,
        publishedAt: status === "published" ? new Date() : null,
      },
    });
    await recordAuditLog({ adminUser, action: "blog.create", targetType: "BlogPost", targetId: post.id, ip });
    return post;
  },

  async updateBlog(id, body, adminUser, ip) {
    const existing = await prisma.blogPost.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError("Blog post not found", "BLOG_NOT_FOUND");

    const data = {};
    const fields = [
      "title", "slug", "description", "content", "category", "tags",
      "featuredImage", "thumbnail", "metaTitle", "metaDescription", "authorName", "status",
    ];
    for (const f of fields) {
      if (body[f] !== undefined) data[f] = body[f];
    }
    if (body.scheduledAt !== undefined) {
      data.scheduledAt = body.scheduledAt ? new Date(body.scheduledAt) : null;
    }
    if (body.status === "published" && !existing.publishedAt) {
      data.publishedAt = new Date();
    }

    const updated = await prisma.blogPost.update({ where: { id }, data });
    await recordAuditLog({ adminUser, action: "blog.update", targetType: "BlogPost", targetId: id, ip });
    return updated;
  },

  async deleteBlog(id, adminUser, ip) {
    const existing = await prisma.blogPost.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError("Blog post not found", "BLOG_NOT_FOUND");
    await prisma.blogPost.delete({ where: { id } });
    await recordAuditLog({ adminUser, action: "blog.delete", targetType: "BlogPost", targetId: id, ip });
    return { deleted: true, id };
  },

  // ─── TEMPLATE CMS ────────────────────────────────────────────────────────────
  async listTemplates({ search = "", category = "", page = 1, limit = 50 }) {
    const { safePage, safeLimit, skip } = paginateQuery(page, limit);
    const where = {};
    if (search.trim()) {
      const q = search.trim();
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { slug: { contains: q, mode: "insensitive" } },
      ];
    }
    if (category) where.category = category;

    const [items, total] = await Promise.all([
      prisma.signatureTemplate.findMany({ where, orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }], skip, take: safeLimit }),
      prisma.signatureTemplate.count({ where }),
    ]);
    return { items, pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit) } };
  },

  async createTemplate(body, adminUser, ip) {
    const { slug, name } = body || {};
    if (!slug || !name) throw new ValidationError("slug and name are required");
    const tpl = await prisma.signatureTemplate.create({
      data: {
        slug: String(slug).trim().toLowerCase(),
        name: String(name).trim(),
        category: String(body.category || "Minimal").trim(),
        description: String(body.description || "").trim(),
        thumbnail: body.thumbnail || null,
        config: body.config || {},
        isPublished: body.isPublished !== undefined ? Boolean(body.isPublished) : true,
        sortOrder: Number(body.sortOrder) || 0,
      },
    });
    await recordAuditLog({ adminUser, action: "template.create", targetType: "SignatureTemplate", targetId: tpl.id, ip });
    return tpl;
  },

  async updateTemplate(id, body, adminUser, ip) {
    const existing = await prisma.signatureTemplate.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError("Template not found", "TEMPLATE_NOT_FOUND");
    const data = {};
    for (const f of ["slug", "name", "category", "description", "thumbnail", "config", "isPublished", "sortOrder"]) {
      if (body[f] !== undefined) data[f] = body[f];
    }
    const updated = await prisma.signatureTemplate.update({ where: { id }, data });
    await recordAuditLog({ adminUser, action: "template.update", targetType: "SignatureTemplate", targetId: id, ip });
    return updated;
  },

  async deleteTemplate(id, adminUser, ip) {
    const existing = await prisma.signatureTemplate.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError("Template not found", "TEMPLATE_NOT_FOUND");
    await prisma.signatureTemplate.delete({ where: { id } });
    await recordAuditLog({ adminUser, action: "template.delete", targetType: "SignatureTemplate", targetId: id, ip });
    return { deleted: true, id };
  },

  // ─── PAGE & CONTENT CMS ──────────────────────────────────────────────────────
  async listPages() {
    return prisma.pageContent.findMany({ orderBy: { slug: "asc" } });
  },

  async upsertPage(body, adminUser, ip) {
    const { slug, title } = body || {};
    if (!slug || !title) throw new ValidationError("slug and title are required");
    const cleanSlug = String(slug).trim().toLowerCase();
    const page = await prisma.pageContent.upsert({
      where: { slug: cleanSlug },
      create: {
        slug: cleanSlug,
        title: String(title).trim(),
        metaTitle: body.metaTitle || null,
        metaDescription: body.metaDescription || null,
        sections: body.sections || {},
        isPublished: body.isPublished !== undefined ? Boolean(body.isPublished) : true,
        updatedBy: adminUser?.email || null,
      },
      update: {
        title: String(title).trim(),
        metaTitle: body.metaTitle !== undefined ? body.metaTitle : undefined,
        metaDescription: body.metaDescription !== undefined ? body.metaDescription : undefined,
        sections: body.sections !== undefined ? body.sections : undefined,
        isPublished: body.isPublished !== undefined ? Boolean(body.isPublished) : undefined,
        updatedBy: adminUser?.email || null,
      },
    });
    await recordAuditLog({ adminUser, action: "page.upsert", targetType: "PageContent", targetId: page.id, ip });
    return page;
  },

  async deletePage(id, adminUser, ip) {
    const existing = await prisma.pageContent.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundError("Page not found", "PAGE_NOT_FOUND");
    await prisma.pageContent.delete({ where: { id } });
    await recordAuditLog({ adminUser, action: "page.delete", targetType: "PageContent", targetId: id, ip });
    return { deleted: true, id };
  },

  // ─── AUDIT LOGS ──────────────────────────────────────────────────────────────
  async listAuditLogs({ search = "", action = "", targetType = "", page = 1, limit = 30 }) {
    const { safePage, safeLimit, skip } = paginateQuery(page, limit);
    const where = {};
    if (search.trim()) {
      const q = search.trim();
      where.OR = [
        { actorEmail: { contains: q, mode: "insensitive" } },
        { action: { contains: q, mode: "insensitive" } },
      ];
    }
    if (action) where.action = action;
    if (targetType) where.targetType = targetType;

    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip, take: safeLimit }),
      prisma.auditLog.count({ where }),
    ]);
    return { items, pagination: { page: safePage, limit: safeLimit, total, totalPages: Math.ceil(total / safeLimit) } };
  },

  // ─── SYSTEM SETTINGS ─────────────────────────────────────────────────────────
  async listSettings() {
    return prisma.systemSetting.findMany({ orderBy: { key: "asc" } });
  },

  async upsertSetting(key, body, adminUser, ip) {
    if (!key) throw new ValidationError("Setting key is required");
    const setting = await prisma.systemSetting.upsert({
      where: { key: String(key).trim() },
      create: {
        key: String(key).trim(),
        value: body?.value ?? {},
        description: body?.description || null,
        updatedBy: adminUser?.email || null,
      },
      update: {
        value: body?.value !== undefined ? body.value : undefined,
        description: body?.description !== undefined ? body.description : undefined,
        updatedBy: adminUser?.email || null,
      },
    });
    await recordAuditLog({ adminUser, action: "setting.upsert", targetType: "SystemSetting", targetId: setting.id, ip });
    return setting;
  },
};

module.exports = adminCmsService;
