const adminCmsService = require("../services/admin-cms.service");

const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    const data = await fn(req);
    return res.status(status).json({ success: true, data });
  } catch (e) {
    next(e);
  }
};

const adminCmsController = {
  // Blogs
  listBlogs: handle((req) => adminCmsService.listBlogs(req.query)),
  listBlogTags: handle(() => adminCmsService.listBlogTags()),
  getBlog: handle((req) => adminCmsService.getBlog(req.params.id)),
  createBlog: handle((req) => adminCmsService.createBlog(req.body, req.adminUser, req.ip), 201),
  importBuiltinBlogs: handle((req) => adminCmsService.importBuiltinBlogs(req.body.posts, req.adminUser, req.ip), 201),
  updateBlog: handle((req) => adminCmsService.updateBlog(req.params.id, req.body, req.adminUser, req.ip)),
  duplicateBlog: handle((req) => adminCmsService.duplicateBlog(req.params.id, req.adminUser, req.ip), 201),
  deleteBlog: handle((req) => adminCmsService.deleteBlog(req.params.id, req.adminUser, req.ip)),

  // Templates
  listTemplates: handle(() => adminCmsService.listTemplates()),
  createTemplate: handle((req) => adminCmsService.createTemplate(req.body, req.adminUser, req.ip), 201),
  updateTemplate: handle((req) => adminCmsService.updateTemplate(req.params.id, req.body, req.adminUser, req.ip)),
  reorderTemplates: handle((req) => adminCmsService.reorderTemplates(req.body.order, req.adminUser, req.ip)),
  deleteTemplate: handle((req) => adminCmsService.deleteTemplate(req.params.id, req.adminUser, req.ip)),

  // Pages
  listPages: handle((req) => adminCmsService.listPages(req.query)),
  getPage: handle((req) => adminCmsService.getPage(req.params.id)),
  createPage: handle((req) => adminCmsService.createPage(req.body, req.adminUser, req.ip), 201),
  updatePage: handle((req) => adminCmsService.updatePage(req.params.id, req.body, req.adminUser, req.ip)),
  deletePage: handle((req) => adminCmsService.deletePage(req.params.id, req.adminUser, req.ip)),

  // Audit logs
  listAuditLogs: handle((req) => adminCmsService.listAuditLogs(req.query)),
};

module.exports = adminCmsController;
