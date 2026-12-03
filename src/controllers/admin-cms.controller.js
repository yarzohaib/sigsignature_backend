const adminCmsService = require("../services/admin-cms.service");

const adminCmsController = {
  // Blogs
  async listBlogs(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.listBlogs(req.query) });
    } catch (e) { next(e); }
  },
  async getBlog(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.getBlog(req.params.id) });
    } catch (e) { next(e); }
  },
  async createBlog(req, res, next) {
    try {
      return res.status(201).json({ success: true, data: await adminCmsService.createBlog(req.body, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },
  async updateBlog(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.updateBlog(req.params.id, req.body, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },
  async deleteBlog(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.deleteBlog(req.params.id, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },

  // Templates
  async listTemplates(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.listTemplates(req.query) });
    } catch (e) { next(e); }
  },
  async createTemplate(req, res, next) {
    try {
      return res.status(201).json({ success: true, data: await adminCmsService.createTemplate(req.body, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },
  async updateTemplate(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.updateTemplate(req.params.id, req.body, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },
  async deleteTemplate(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.deleteTemplate(req.params.id, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },

  // Pages
  async listPages(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.listPages() });
    } catch (e) { next(e); }
  },
  async upsertPage(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.upsertPage(req.body, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },
  async deletePage(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.deletePage(req.params.id, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },

  // Audit Logs
  async listAuditLogs(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.listAuditLogs(req.query) });
    } catch (e) { next(e); }
  },

  // System Settings
  async listSettings(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.listSettings() });
    } catch (e) { next(e); }
  },
  async upsertSetting(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await adminCmsService.upsertSetting(req.params.key, req.body, req.adminUser, req.ip) });
    } catch (e) { next(e); }
  },
};

module.exports = adminCmsController;
