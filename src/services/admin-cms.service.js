/**
 * Admin Panel CMS: blog posts, signature template catalog, website pages, audit logs.
 *
 * Blog status model:
 *   draft      not visible on the public site
 *   published  visible (publishedAt is the public date)
 *   scheduled  becomes visible automatically once scheduledAt <= NOW() (no cron needed)
 */
const { randomUUID } = require("crypto");
const { query, ensureAdminTables, paginate, pageResult, recordAuditLog } = require("./admin/db");
const { NotFoundError, BadRequestError, ConflictError } = require("../utils/errors");

const LIVE_BLOG_SQL = `("status" = 'published' OR ("status" = 'scheduled' AND "scheduledAt" <= NOW()))`;

function isUniqueViolation(err) {
  return err && err.code === "23505";
}

function estimateReadingTime(content) {
  const words = String(content || "").trim().split(/\s+/).filter(Boolean).length;
  return `${Math.max(1, Math.round(words / 220))} min read`;
}

function withBlogComputed(row) {
  if (!row) return row;
  const isLive =
    row.status === "published" ||
    (row.status === "scheduled" && row.scheduledAt && new Date(row.scheduledAt).getTime() <= Date.now());
  return {
    ...row,
    isLive,
    effectiveStatus: isLive ? "published" : row.status,
    readingTime: estimateReadingTime(row.content),
  };
}

/** Works out publishedAt/scheduledAt for a status transition. */
function resolvePublication(status, body, existing = null) {
  if (status === "scheduled") {
    const when = body.scheduledAt ? new Date(body.scheduledAt) : existing?.scheduledAt ? new Date(existing.scheduledAt) : null;
    if (!when || Number.isNaN(when.getTime())) {
      throw new BadRequestError("Choose a date and time to schedule this post");
    }
    // An unchanged schedule (e.g. editing the text of a post whose time already passed) is allowed.
    const unchanged =
      existing?.status === "scheduled" &&
      existing.scheduledAt &&
      new Date(existing.scheduledAt).getTime() === when.getTime();
    if (when.getTime() <= Date.now() && !unchanged) {
      throw new BadRequestError("The scheduled publish time must be in the future");
    }
    return { scheduledAt: when, publishedAt: when };
  }
  if (status === "published") {
    const explicit = body.publishedAt ? new Date(body.publishedAt) : null;
    const publishedAt =
      explicit && !Number.isNaN(explicit.getTime())
        ? explicit
        : existing?.publishedAt && existing.status === "published"
          ? new Date(existing.publishedAt)
          : new Date();
    return { scheduledAt: null, publishedAt };
  }
  // draft: keep the original publish date (if any) so re-publishing keeps history; it is hidden anyway.
  return {
    scheduledAt: null,
    publishedAt: body.publishedAt ? new Date(body.publishedAt) : existing?.publishedAt || null,
  };
}

const BLOG_SORTS = {
  newest: `"createdAt" DESC`,
  updated: `"updatedAt" DESC`,
  published: `"publishedAt" DESC NULLS LAST`,
  title: `LOWER("title") ASC`,
};

const adminCmsService = {
  recordAuditLog,

  // ─── BLOG CMS ────────────────────────────────────────────────────────────────
  async listBlogs({ search = "", status = "", category = "", tag = "", sort = "newest", page, limit } = {}) {
    await ensureAdminTables();
    const p = paginate(page, limit);
    const conds = [];
    const params = [];
    const term = String(search || "").trim();
    if (term) {
      params.push(`%${term}%`);
      conds.push(`("title" ILIKE $${params.length} OR "slug" ILIKE $${params.length} OR "authorName" ILIKE $${params.length})`);
    }
    if (status === "published") conds.push(LIVE_BLOG_SQL);
    else if (status === "scheduled") conds.push(`("status" = 'scheduled' AND "scheduledAt" > NOW())`);
    else if (status === "draft") conds.push(`"status" = 'draft'`);
    if (category) {
      params.push(category);
      conds.push(`"category" = $${params.length}`);
    }
    if (tag) {
      params.push(tag);
      conds.push(`$${params.length} = ANY("tags")`);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const countRes = await query(`SELECT COUNT(*)::int AS count FROM "BlogPost" ${where}`, params);
    const total = Number(countRes.rows[0]?.count || 0);
    const rowsRes = await query(
      `SELECT * FROM "BlogPost" ${where} ORDER BY ${BLOG_SORTS[sort] || BLOG_SORTS.newest}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, p.limit, p.offset]
    );
    const counts = await query(
      `SELECT
         COUNT(*)::int AS "all",
         COUNT(*) FILTER (WHERE ${LIVE_BLOG_SQL})::int AS "published",
         COUNT(*) FILTER (WHERE "status" = 'scheduled' AND "scheduledAt" > NOW())::int AS "scheduled",
         COUNT(*) FILTER (WHERE "status" = 'draft')::int AS "draft"
       FROM "BlogPost"`
    );
    // Content can be large; the listing only needs a summary.
    const items = rowsRes.rows.map((r) => {
      const computed = withBlogComputed(r);
      delete computed.content;
      return computed;
    });
    return { ...pageResult(items, total, p), counts: counts.rows[0] };
  },

  async getBlog(id) {
    await ensureAdminTables();
    const res = await query(`SELECT * FROM "BlogPost" WHERE "id" = $1 LIMIT 1`, [id]);
    if (!res.rows[0]) throw new NotFoundError("Blog post not found", "BLOG_NOT_FOUND");
    return withBlogComputed(res.rows[0]);
  },

  async listBlogTags() {
    await ensureAdminTables();
    const res = await query(
      `SELECT tag, COUNT(*)::int AS count FROM "BlogPost", UNNEST("tags") AS tag GROUP BY tag ORDER BY count DESC, tag ASC`
    );
    return res.rows;
  },

  async createBlog(body, adminUser, ip) {
    await ensureAdminTables();
    const status = body.status || "draft";
    const { scheduledAt, publishedAt } = resolvePublication(status, body);
    const id = randomUUID();
    try {
      const res = await query(
        `INSERT INTO "BlogPost" (
          "id", "title", "slug", "description", "content", "category", "tags",
          "featuredImage", "thumbnail", "metaTitle", "metaDescription", "authorName", "authorRole",
          "status", "scheduledAt", "publishedAt", "createdBy", "updatedBy"
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17)
        RETURNING *`,
        [
          id,
          body.title,
          body.slug,
          body.description || "",
          body.content,
          body.category || "General",
          body.tags || [],
          body.featuredImage || null,
          body.thumbnail || null,
          body.metaTitle || null,
          body.metaDescription || null,
          body.authorName || "Sig Signature Team",
          body.authorRole || null,
          status,
          scheduledAt,
          publishedAt,
          adminUser?.email || null,
        ]
      );
      await recordAuditLog({
        adminUser,
        action: "blog.create",
        targetType: "BlogPost",
        targetId: id,
        metadata: { title: body.title, slug: body.slug, status },
        ip,
      });
      return withBlogComputed(res.rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictError("Another post already uses this URL slug", "BLOG_SLUG_TAKEN");
      throw err;
    }
  },

  /**
   * Import the website's built-in (code) posts so they can be managed here.
   * Posts whose slug already exists in the CMS are skipped. Every given slug is then marked as
   * imported, so the website serves only the CMS copy from now on.
   */
  async importBuiltinBlogs(posts, adminUser, ip) {
    await ensureAdminTables();
    const settingsService = require("./settings.service");
    const slugs = posts.map((p) => p.slug);
    const existing = await query(`SELECT "slug" FROM "BlogPost" WHERE "slug" = ANY($1)`, [slugs]);
    const taken = new Set(existing.rows.map((r) => r.slug));
    const imported = [];
    for (const p of posts) {
      if (taken.has(p.slug)) continue;
      await query(
        `INSERT INTO "BlogPost" (
          "id", "title", "slug", "description", "content", "category", "tags",
          "featuredImage", "thumbnail", "metaTitle", "metaDescription", "authorName", "authorRole",
          "status", "scheduledAt", "publishedAt", "createdBy", "updatedBy", "createdAt", "updatedAt"
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'published',NULL,$14,$15,$15,$14,NOW())
        ON CONFLICT ("slug") DO NOTHING`,
        [
          randomUUID(),
          p.title,
          p.slug,
          p.description || "",
          p.content,
          p.category || "General",
          p.tags || [],
          p.featuredImage || null,
          p.thumbnail || null,
          p.metaTitle || null,
          p.metaDescription || null,
          p.authorName || "Sig Signature Team",
          p.authorRole || null,
          new Date(p.publishedAt),
          adminUser?.email || null,
        ]
      );
      imported.push(p.slug);
    }
    const current = await settingsService.getSetting("blog.importedBuiltinSlugs");
    const merged = Array.from(new Set([...(current || []), ...slugs]));
    await settingsService.updateSetting("blog.importedBuiltinSlugs", merged, adminUser?.email);
    await recordAuditLog({
      adminUser,
      action: "blog.import",
      targetType: "BlogPost",
      metadata: { imported: imported.length, skipped: posts.length - imported.length },
      ip,
    });
    return { imported: imported.length, skipped: posts.length - imported.length, importedSlugs: merged };
  },

  async updateBlog(id, body, adminUser, ip) {
    await ensureAdminTables();
    const existing = await this.getBlog(id);
    const sets = [];
    const params = [];
    const push = (col, val) => {
      params.push(val);
      sets.push(`"${col}" = $${params.length}`);
    };

    const fields = [
      "title", "slug", "description", "content", "category", "tags", "featuredImage", "thumbnail",
      "metaTitle", "metaDescription", "authorName", "authorRole",
    ];
    for (const f of fields) {
      if (body[f] !== undefined) push(f, body[f] === "" && f !== "description" ? null : body[f]);
    }

    const statusChanged = body.status !== undefined && body.status !== existing.status;
    const touchesDates = body.scheduledAt !== undefined || body.publishedAt !== undefined;
    if (body.status !== undefined || touchesDates) {
      const status = body.status || existing.status;
      const { scheduledAt, publishedAt } = resolvePublication(status, body, existing);
      push("status", status);
      push("scheduledAt", scheduledAt);
      push("publishedAt", publishedAt);
    }

    if (sets.length === 0) return existing;
    push("updatedBy", adminUser?.email || null);
    params.push(id);
    try {
      const res = await query(
        `UPDATE "BlogPost" SET ${sets.join(", ")}, "updatedAt" = NOW() WHERE "id" = $${params.length} RETURNING *`,
        params
      );
      const updated = withBlogComputed(res.rows[0]);
      const action = statusChanged
        ? body.status === "published"
          ? "blog.publish"
          : body.status === "scheduled"
            ? "blog.schedule"
            : "blog.unpublish"
        : "blog.update";
      await recordAuditLog({
        adminUser,
        action,
        targetType: "BlogPost",
        targetId: id,
        metadata: { title: updated.title, slug: updated.slug, status: updated.status },
        ip,
      });
      return updated;
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictError("Another post already uses this URL slug", "BLOG_SLUG_TAKEN");
      throw err;
    }
  },

  async duplicateBlog(id, adminUser, ip) {
    const source = await this.getBlog(id);
    let slug = `${source.slug}-copy`.slice(0, 110);
    for (let i = 2; i < 50; i++) {
      const taken = await query(`SELECT 1 FROM "BlogPost" WHERE "slug" = $1`, [slug]);
      if (!taken.rows[0]) break;
      slug = `${source.slug}-copy-${i}`.slice(0, 110);
    }
    return this.createBlog(
      {
        ...source,
        title: `${source.title} (Copy)`.slice(0, 200),
        slug,
        status: "draft",
        scheduledAt: null,
        publishedAt: null,
      },
      adminUser,
      ip
    );
  },

  async deleteBlog(id, adminUser, ip) {
    await ensureAdminTables();
    const res = await query(`DELETE FROM "BlogPost" WHERE "id" = $1 RETURNING "id", "title", "slug"`, [id]);
    if (!res.rows[0]) throw new NotFoundError("Blog post not found", "BLOG_NOT_FOUND");
    await recordAuditLog({
      adminUser,
      action: "blog.delete",
      targetType: "BlogPost",
      targetId: id,
      metadata: { title: res.rows[0].title, slug: res.rows[0].slug },
      ip,
    });
    return { deleted: true, id };
  },

  // ─── TEMPLATE CATALOG ────────────────────────────────────────────────────────
  /**
   * Rows in "SignatureTemplate" are catalog entries keyed by `slug`:
   *  - slug equal to a built-in template id  -> overrides that template (name, category, visibility, order...)
   *  - any other slug                          -> a new variant that renders with config.baseTemplateId
   */
  async listTemplates() {
    await ensureAdminTables();
    const res = await query(`SELECT * FROM "SignatureTemplate" ORDER BY "sortOrder" ASC, "createdAt" ASC`);
    return res.rows;
  },

  async createTemplate(body, adminUser, ip) {
    await ensureAdminTables();
    const id = randomUUID();
    try {
      const res = await query(
        `INSERT INTO "SignatureTemplate" ("id", "slug", "name", "category", "description", "thumbnail", "config", "isPublished", "sortOrder")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [
          id,
          body.slug,
          body.name,
          body.category || "Minimal",
          body.description || "",
          body.thumbnail || null,
          JSON.stringify(body.config || {}),
          body.isPublished !== undefined ? body.isPublished : true,
          body.sortOrder ?? 0,
        ]
      );
      await recordAuditLog({
        adminUser,
        action: "template.create",
        targetType: "SignatureTemplate",
        targetId: id,
        metadata: { slug: body.slug, name: body.name },
        ip,
      });
      return res.rows[0];
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictError("A template with this ID already exists", "TEMPLATE_SLUG_TAKEN");
      throw err;
    }
  },

  async updateTemplate(id, body, adminUser, ip) {
    await ensureAdminTables();
    const sets = [];
    const params = [];
    for (const f of ["name", "category", "description", "thumbnail", "isPublished", "sortOrder"]) {
      if (body[f] !== undefined) {
        params.push(body[f]);
        sets.push(`"${f}" = $${params.length}`);
      }
    }
    if (body.config !== undefined) {
      params.push(JSON.stringify(body.config));
      sets.push(`"config" = $${params.length}`);
    }
    if (sets.length === 0) {
      const r = await query(`SELECT * FROM "SignatureTemplate" WHERE "id" = $1`, [id]);
      if (!r.rows[0]) throw new NotFoundError("Template not found", "TEMPLATE_NOT_FOUND");
      return r.rows[0];
    }
    params.push(id);
    const res = await query(
      `UPDATE "SignatureTemplate" SET ${sets.join(", ")}, "updatedAt" = NOW() WHERE "id" = $${params.length} RETURNING *`,
      params
    );
    if (!res.rows[0]) throw new NotFoundError("Template not found", "TEMPLATE_NOT_FOUND");
    const action =
      body.isPublished === true && Object.keys(body).length === 1
        ? "template.publish"
        : body.isPublished === false && Object.keys(body).length === 1
          ? "template.unpublish"
          : "template.update";
    await recordAuditLog({
      adminUser,
      action,
      targetType: "SignatureTemplate",
      targetId: id,
      metadata: { slug: res.rows[0].slug, name: res.rows[0].name },
      ip,
    });
    return res.rows[0];
  },

  async reorderTemplates(order, adminUser, ip) {
    await ensureAdminTables();
    for (let i = 0; i < order.length; i++) {
      await query(`UPDATE "SignatureTemplate" SET "sortOrder" = $1, "updatedAt" = NOW() WHERE "id" = $2`, [i, order[i]]);
    }
    await recordAuditLog({ adminUser, action: "template.reorder", targetType: "SignatureTemplate", metadata: { count: order.length }, ip });
    return this.listTemplates();
  },

  async deleteTemplate(id, adminUser, ip) {
    await ensureAdminTables();
    const res = await query(`DELETE FROM "SignatureTemplate" WHERE "id" = $1 RETURNING "id", "slug", "name"`, [id]);
    if (!res.rows[0]) throw new NotFoundError("Template not found", "TEMPLATE_NOT_FOUND");
    await recordAuditLog({
      adminUser,
      action: "template.delete",
      targetType: "SignatureTemplate",
      targetId: id,
      metadata: { slug: res.rows[0].slug, name: res.rows[0].name },
      ip,
    });
    return { deleted: true, id };
  },

  // ─── PAGES ───────────────────────────────────────────────────────────────────
  async listPages({ search = "" } = {}) {
    await ensureAdminTables();
    const params = [];
    let where = "";
    if (String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      where = `WHERE ("title" ILIKE $1 OR "slug" ILIKE $1)`;
    }
    const res = await query(`SELECT * FROM "PageContent" ${where} ORDER BY "updatedAt" DESC`, params);
    return res.rows.map(normalizePage);
  },

  async getPage(id) {
    await ensureAdminTables();
    const res = await query(`SELECT * FROM "PageContent" WHERE "id" = $1 LIMIT 1`, [id]);
    if (!res.rows[0]) throw new NotFoundError("Page not found", "PAGE_NOT_FOUND");
    return normalizePage(res.rows[0]);
  },

  async createPage(body, adminUser, ip) {
    await ensureAdminTables();
    const id = randomUUID();
    try {
      const res = await query(
        `INSERT INTO "PageContent" ("id", "slug", "title", "metaTitle", "metaDescription", "sections", "isPublished", "updatedBy")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          id,
          body.slug,
          body.title,
          body.metaTitle || null,
          body.metaDescription || null,
          JSON.stringify(body.sections || []),
          body.isPublished ?? false,
          adminUser?.email || null,
        ]
      );
      await recordAuditLog({ adminUser, action: "page.create", targetType: "PageContent", targetId: id, metadata: { slug: body.slug }, ip });
      return normalizePage(res.rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictError("Another page already uses this URL slug", "PAGE_SLUG_TAKEN");
      throw err;
    }
  },

  async updatePage(id, body, adminUser, ip) {
    await ensureAdminTables();
    const existing = await this.getPage(id);
    const sets = [];
    const params = [];
    for (const f of ["slug", "title", "metaTitle", "metaDescription", "isPublished"]) {
      if (body[f] !== undefined) {
        params.push(body[f] === "" ? null : body[f]);
        sets.push(`"${f}" = $${params.length}`);
      }
    }
    if (body.sections !== undefined) {
      params.push(JSON.stringify(body.sections));
      sets.push(`"sections" = $${params.length}`);
    }
    if (sets.length === 0) return existing;
    params.push(adminUser?.email || null);
    sets.push(`"updatedBy" = $${params.length}`);
    params.push(id);
    try {
      const res = await query(
        `UPDATE "PageContent" SET ${sets.join(", ")}, "updatedAt" = NOW() WHERE "id" = $${params.length} RETURNING *`,
        params
      );
      const action =
        body.isPublished !== undefined && body.isPublished !== existing.isPublished
          ? body.isPublished ? "page.publish" : "page.unpublish"
          : "page.update";
      await recordAuditLog({ adminUser, action, targetType: "PageContent", targetId: id, metadata: { slug: res.rows[0].slug }, ip });
      return normalizePage(res.rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictError("Another page already uses this URL slug", "PAGE_SLUG_TAKEN");
      throw err;
    }
  },

  async deletePage(id, adminUser, ip) {
    await ensureAdminTables();
    const res = await query(`DELETE FROM "PageContent" WHERE "id" = $1 RETURNING "id", "slug"`, [id]);
    if (!res.rows[0]) throw new NotFoundError("Page not found", "PAGE_NOT_FOUND");
    await recordAuditLog({ adminUser, action: "page.delete", targetType: "PageContent", targetId: id, metadata: { slug: res.rows[0].slug }, ip });
    return { deleted: true, id };
  },

  // ─── AUDIT LOGS ──────────────────────────────────────────────────────────────
  async listAuditLogs({ search = "", action = "", targetType = "", actor = "", from = "", to = "", page, limit } = {}) {
    await ensureAdminTables();
    const p = paginate(page, limit, { defaultLimit: 30 });
    const conds = [];
    const params = [];
    const term = String(search || "").trim();
    if (term) {
      params.push(`%${term}%`);
      const i = params.length;
      conds.push(`("actorEmail" ILIKE $${i} OR "action" ILIKE $${i} OR "targetId" ILIKE $${i} OR "metadata"::text ILIKE $${i})`);
    }
    if (action) {
      params.push(`${action}%`);
      conds.push(`"action" LIKE $${params.length}`);
    }
    if (targetType) {
      params.push(targetType);
      conds.push(`"targetType" = $${params.length}`);
    }
    if (actor) {
      params.push(String(actor).toLowerCase());
      conds.push(`LOWER("actorEmail") = $${params.length}`);
    }
    const fromDate = from ? new Date(from) : null;
    if (fromDate && !Number.isNaN(fromDate.getTime())) {
      params.push(fromDate);
      conds.push(`"createdAt" >= $${params.length}`);
    }
    const toDate = to ? new Date(to) : null;
    if (toDate && !Number.isNaN(toDate.getTime())) {
      // Inclusive end-of-day when only a date is supplied.
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(to))) toDate.setUTCHours(23, 59, 59, 999);
      params.push(toDate);
      conds.push(`"createdAt" <= $${params.length}`);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    const countRes = await query(`SELECT COUNT(*)::int AS count FROM "AuditLog" ${where}`, params);
    const total = Number(countRes.rows[0]?.count || 0);
    const rowsRes = await query(
      `SELECT * FROM "AuditLog" ${where} ORDER BY "createdAt" DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, p.limit, p.offset]
    );
    const actors = await query(`SELECT DISTINCT "actorEmail" FROM "AuditLog" ORDER BY "actorEmail" ASC LIMIT 100`);
    return { ...pageResult(rowsRes.rows, total, p), actors: actors.rows.map((r) => r.actorEmail) };
  },

  // ─── PUBLIC (website) READS ──────────────────────────────────────────────────
  async listPublishedBlogs() {
    await ensureAdminTables();
    const res = await query(
      `SELECT "id", "title", "slug", "description", "category", "tags", "featuredImage", "thumbnail",
              "authorName", "authorRole", "publishedAt", "updatedAt", LENGTH("content") AS "contentLength",
              array_length(regexp_split_to_array(trim("content"), '\\s+'), 1) AS "wordCount"
       FROM "BlogPost" WHERE ${LIVE_BLOG_SQL}
       ORDER BY "publishedAt" DESC NULLS LAST LIMIT 500`
    );
    return res.rows.map((r) => ({
      ...r,
      readingTime: `${Math.max(1, Math.round(Number(r.wordCount || 0) / 220))} min read`,
    }));
  },

  async getPublishedBlog(slug) {
    await ensureAdminTables();
    const res = await query(`SELECT * FROM "BlogPost" WHERE "slug" = $1 AND ${LIVE_BLOG_SQL} LIMIT 1`, [slug]);
    if (!res.rows[0]) throw new NotFoundError("Blog post not found", "BLOG_NOT_FOUND");
    const post = withBlogComputed(res.rows[0]);
    delete post.createdBy;
    delete post.updatedBy;
    return post;
  },

  async listPublishedPages() {
    await ensureAdminTables();
    const res = await query(
      `SELECT "slug", "title", "metaDescription", "updatedAt" FROM "PageContent" WHERE "isPublished" = true ORDER BY "title" ASC`
    );
    return res.rows;
  },

  async getPublishedPage(slug) {
    await ensureAdminTables();
    const res = await query(`SELECT * FROM "PageContent" WHERE "slug" = $1 AND "isPublished" = true LIMIT 1`, [slug]);
    if (!res.rows[0]) throw new NotFoundError("Page not found", "PAGE_NOT_FOUND");
    const page = normalizePage(res.rows[0]);
    delete page.updatedBy;
    return page;
  },

  async getTemplateCatalog() {
    await ensureAdminTables();
    const res = await query(
      `SELECT "slug", "name", "category", "description", "thumbnail", "config", "isPublished", "sortOrder", "updatedAt"
       FROM "SignatureTemplate" ORDER BY "sortOrder" ASC, "createdAt" ASC`
    );
    return res.rows;
  },
};

function normalizePage(row) {
  if (!row) return row;
  // Older rows stored sections as an object; the editor works with an ordered array.
  const sections = Array.isArray(row.sections) ? row.sections : [];
  return { ...row, sections };
}

module.exports = adminCmsService;
