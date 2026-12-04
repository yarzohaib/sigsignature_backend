const express = require("express");
const { createRateLimiter } = require("../middleware/rateLimiter.middleware");
const adminCmsService = require("../services/admin-cms.service");
const settingsService = require("../services/settings.service");

/**
 * Read-only content for the public website (blog posts, CMS pages, template catalog, site config).
 * Only published content is exposed. Responses are short-lived cacheable.
 */
const router = express.Router();

// The Next.js server fetches these on behalf of many visitors, so the limit is generous.
const publicContentLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 600,
  prefix: "public_content",
});

router.use(publicContentLimiter);
router.use((req, res, next) => {
  res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=300");
  next();
});

const handle = (fn) => async (req, res, next) => {
  try {
    res.status(200).json({ success: true, data: await fn(req) });
  } catch (e) {
    next(e);
  }
};

const slugOk = (s) => typeof s === "string" && /^[a-z0-9-]{1,120}$/.test(s);

router.get("/blogs", handle(() => adminCmsService.listPublishedBlogs()));
router.get("/blogs/:slug", (req, res, next) => {
  if (!slugOk(req.params.slug)) return res.status(404).json({ success: false, message: "Blog post not found" });
  return handle(() => adminCmsService.getPublishedBlog(req.params.slug))(req, res, next);
});
router.get("/pages", handle(() => adminCmsService.listPublishedPages()));
router.get("/pages/:slug", (req, res, next) => {
  if (!slugOk(req.params.slug)) return res.status(404).json({ success: false, message: "Page not found" });
  return handle(() => adminCmsService.getPublishedPage(req.params.slug))(req, res, next);
});
router.get("/templates", handle(() => adminCmsService.getTemplateCatalog()));
router.get("/site-config", handle(() => settingsService.getPublicSettings()));

module.exports = router;
