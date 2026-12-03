const express = require("express");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/admin.middleware");
const adminController = require("../controllers/admin.controller");
const adminCmsController = require("../controllers/admin-cms.controller");

const router = express.Router();

router.use(authenticate);
router.use(requireAdmin);

router.get("/stats", adminController.getStats);

router.get("/users", adminController.listUsers);
router.get("/users/:id", adminController.getUser);
router.patch("/users/:id", adminController.updateUser);
router.delete("/users/:id", adminController.deleteUser);

router.get("/signatures", adminController.listSignatures);
router.delete("/signatures/:id", adminController.deleteSignature);

// Blog CMS
router.get("/blogs", adminCmsController.listBlogs);
router.get("/blogs/:id", adminCmsController.getBlog);
router.post("/blogs", adminCmsController.createBlog);
router.patch("/blogs/:id", adminCmsController.updateBlog);
router.delete("/blogs/:id", adminCmsController.deleteBlog);

// Template CMS
router.get("/templates", adminCmsController.listTemplates);
router.post("/templates", adminCmsController.createTemplate);
router.patch("/templates/:id", adminCmsController.updateTemplate);
router.delete("/templates/:id", adminCmsController.deleteTemplate);

// Page & Content CMS
router.get("/pages", adminCmsController.listPages);
router.put("/pages", adminCmsController.upsertPage);
router.delete("/pages/:id", adminCmsController.deletePage);

// Audit Logs
router.get("/logs", adminCmsController.listAuditLogs);

// System Settings
router.get("/settings", adminCmsController.listSettings);
router.put("/settings/:key", adminCmsController.upsertSetting);

module.exports = router;
