const express = require("express");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin, requirePermission } = require("../middleware/admin.middleware");
const { validate, validateParams } = require("../middleware/validate.middleware");
const { createRateLimiter } = require("../middleware/rateLimiter.middleware");
const adminController = require("../controllers/admin.controller");
const cms = require("../controllers/admin-cms.controller");
const v = require("../validators/admin.validator");

const router = express.Router();

// Generous per-admin limiter: the panel is interactive but must not be usable for bulk scraping.
const adminLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 300,
  prefix: "admin",
  keyGenerator: (req) => req.user?.sub || req.ip,
});

router.use(authenticate);
router.use(adminLimiter);
router.use(requireAdmin);

const id = validateParams(v.idParamSchema);
const can = requirePermission;

// Session & profile
router.get("/me", adminController.getMe);
router.patch("/me/preferences", validate(v.preferencesSchema), adminController.updatePreferences);

// Dashboard
router.get("/stats", can("dashboard.view"), adminController.getStats);

// Users
router.get("/users", can("users.view"), adminController.listUsers);
router.get("/users/:id", can("users.view"), id, adminController.getUser);
router.patch("/users/:id", can("users.manage"), id, validate(v.updateUserSchema), adminController.updateUser);
router.post("/users/:id/actions", can("users.manage"), id, validate(v.userActionSchema), adminController.userAction);
router.delete("/users/:id", can("users.manage"), id, adminController.deleteUser);

// Signatures
router.get("/signatures", can("signatures.manage"), adminController.listSignatures);
router.get("/signatures/usage", can("content.manage"), adminController.getTemplateUsage);
router.get("/signatures/:id", can("signatures.manage"), id, adminController.getSignature);
router.delete("/signatures/:id", can("signatures.manage"), id, adminController.deleteSignature);

// Teams
router.get("/teams", can("teams.manage"), adminController.listTeams);
router.get("/teams/:id", can("teams.manage"), id, adminController.getTeam);
router.patch("/teams/:id", can("teams.manage"), id, validate(v.updateTeamSchema), adminController.updateTeam);
router.delete("/teams/:id", can("teams.manage"), id, adminController.deleteTeam);

// Integrations
router.get("/integrations", can("integrations.manage"), adminController.listIntegrations);
router.delete("/integrations/:id", can("integrations.manage"), id, adminController.deleteIntegration);

// Blog CMS
router.get("/blogs", can("content.manage"), cms.listBlogs);
router.get("/blogs/tags", can("content.manage"), cms.listBlogTags);
router.get("/blogs/:id", can("content.manage"), id, cms.getBlog);
router.post("/blogs", can("content.manage"), validate(v.createBlogSchema), cms.createBlog);
router.post("/blogs/import", can("content.manage"), validate(v.importBlogsSchema), cms.importBuiltinBlogs);
router.patch("/blogs/:id", can("content.manage"), id, validate(v.updateBlogSchema), cms.updateBlog);
router.post("/blogs/:id/duplicate", can("content.manage"), id, cms.duplicateBlog);
router.delete("/blogs/:id", can("content.manage"), id, cms.deleteBlog);

// Template catalog
router.get("/templates", can("content.manage"), cms.listTemplates);
router.post("/templates", can("content.manage"), validate(v.createTemplateSchema), cms.createTemplate);
router.put("/templates/order", can("content.manage"), validate(v.reorderTemplatesSchema), cms.reorderTemplates);
router.patch("/templates/:id", can("content.manage"), id, validate(v.updateTemplateSchema), cms.updateTemplate);
router.delete("/templates/:id", can("content.manage"), id, cms.deleteTemplate);

// Pages
router.get("/pages", can("content.manage"), cms.listPages);
router.get("/pages/:id", can("content.manage"), id, cms.getPage);
router.post("/pages", can("content.manage"), validate(v.createPageSchema), cms.createPage);
router.patch("/pages/:id", can("content.manage"), id, validate(v.updatePageSchema), cms.updatePage);
router.delete("/pages/:id", can("content.manage"), id, cms.deletePage);

// CMS image uploads
router.post("/uploads/presign", can("content.manage"), validate(v.adminUploadSchema), adminController.presignUpload);

// Activity & audit logs
router.get("/logs", can("logs.view"), cms.listAuditLogs);
router.get("/activity", can("logs.view"), adminController.listPlatformActivity);

// Notifications
router.get("/notifications", can("notifications.view"), adminController.listNotifications);
router.post("/notifications/read", can("notifications.view"), validate(v.markReadSchema), adminController.markNotificationsRead);

// Notifications sent to users (dashboard bell)
const userNotifications = require("../services/userNotification.service");
const wrap = (fn, status = 200) => async (req, res, next) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (err) {
    next(err);
  }
};
router.get("/user-notifications", can("notifications.send"), wrap((req) => userNotifications.list(req.query)));
router.get(
  "/user-notifications/audience",
  can("notifications.send"),
  wrap(async () => {
    const [all, pro, free] = await Promise.all(["all", "pro", "free"].map((a) => userNotifications.countAudience(a)));
    return { all, pro, free };
  })
);
router.post(
  "/user-notifications",
  can("notifications.send"),
  validate(v.sendUserNotificationSchema),
  wrap((req) => userNotifications.send(req.body, req.adminUser, req.ip), 201)
);
router.delete("/user-notifications/:id", can("notifications.send"), id, wrap((req) => userNotifications.remove(req.params.id, req.adminUser, req.ip)));

// Contact inbox
router.get("/inbox", can("inbox.manage"), adminController.listInbox);
router.patch("/inbox/:id", can("inbox.manage"), id, validate(v.updateInboxSchema), adminController.updateInbox);
router.delete("/inbox/:id", can("inbox.manage"), id, adminController.deleteInbox);

// System settings
router.get("/settings", can("settings.manage"), adminController.listSettings);
// Content editors may manage the blog/template category lists; everything else needs settings.manage.
const CONTENT_SETTING_KEYS = new Set(["blog.categories", "template.categories"]);
const canEditSetting = (req, res, next) =>
  requirePermission(CONTENT_SETTING_KEYS.has(req.params.key) ? "content.manage" : "settings.manage")(req, res, next);
router.put("/settings/:key", canEditSetting, validate(v.settingValueSchema), adminController.updateSetting);
router.delete("/settings/:key", can("settings.manage"), adminController.resetSetting);

// Admin members (super admin only)
router.get("/admins", can("admins.manage"), adminController.listAdmins);
router.post("/admins", can("admins.manage"), validate(v.upsertAdminSchema), adminController.upsertAdmin);
router.delete("/admins/:email", can("admins.manage"), adminController.removeAdmin);

module.exports = router;
