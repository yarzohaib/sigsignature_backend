const adminService = require("../services/admin.service");
const adminOpsService = require("../services/admin-ops.service");
const settingsService = require("../services/settings.service");
const { createAdminUploadUrl } = require("../services/upload.service");
const { recordAuditLog } = require("../services/admin/db");

/** Wraps a handler `(req) => data` into the standard `{ success, data }` envelope. */
const handle = (fn, status = 200) => async (req, res, next) => {
  try {
    const data = await fn(req);
    return res.status(status).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

const adminController = {
  // Session / profile
  getMe: handle(async (req) => ({
    ...req.adminUser,
    preferences: await adminOpsService.getPreferences(req.adminUser.email),
  })),
  updatePreferences: handle((req) => adminOpsService.updatePreferences(req.adminUser, req.body)),

  // Dashboard
  getStats: handle(() => adminService.getDashboardStats()),

  // Users
  listUsers: handle((req) => adminService.listUsers(req.query)),
  getUser: handle((req) => adminService.getUserById(req.params.id)),
  updateUser: handle((req) => adminService.updateUser(req.params.id, req.body, req.adminUser, req.ip)),
  userAction: handle((req) => adminService.performUserAction(req.params.id, req.body, req.adminUser, req.ip)),
  deleteUser: handle((req) => adminService.deleteUser(req.params.id, req.adminUser, req.ip)),

  // Signatures
  listSignatures: handle((req) => adminService.listSignatures(req.query)),
  getSignature: handle((req) => adminService.getSignature(req.params.id)),
  deleteSignature: handle((req) => adminService.deleteSignature(req.params.id, req.adminUser, req.ip)),
  getTemplateUsage: handle(() => adminService.getTemplateUsage()),

  // Teams
  listTeams: handle((req) => adminService.listTeams(req.query)),
  getTeam: handle((req) => adminService.getTeam(req.params.id)),
  updateTeam: handle((req) => adminService.updateTeam(req.params.id, req.body, req.adminUser, req.ip)),
  deleteTeam: handle((req) => adminService.deleteTeam(req.params.id, req.adminUser, req.ip)),

  // Integrations
  listIntegrations: handle((req) => adminService.listIntegrations(req.query)),
  deleteIntegration: handle((req) => adminService.deleteIntegration(req.params.id, req.adminUser, req.ip)),

  // Activity
  listPlatformActivity: handle((req) => adminService.listPlatformActivity(req.query)),

  // Admin members
  listAdmins: handle(() => adminOpsService.listAdmins()),
  upsertAdmin: handle((req) => adminOpsService.upsertAdmin(req.body, req.adminUser, req.ip)),
  removeAdmin: handle((req) => adminOpsService.removeAdmin(req.params.email, req.adminUser, req.ip)),

  // Notifications
  listNotifications: handle((req) => adminOpsService.listNotifications(req.adminUser, req.query)),
  markNotificationsRead: handle((req) => adminOpsService.markNotificationsRead(req.adminUser, req.body)),

  // Inbox
  listInbox: handle((req) => adminOpsService.listContactSubmissions(req.query)),
  updateInbox: handle((req) => adminOpsService.updateContactSubmission(req.params.id, req.body, req.adminUser, req.ip)),
  deleteInbox: handle((req) => adminOpsService.deleteContactSubmission(req.params.id, req.adminUser, req.ip)),

  // Settings
  listSettings: handle(() => settingsService.listSettings()),
  updateSetting: handle(async (req) => {
    const result = await settingsService.updateSetting(req.params.key, req.body.value, req.adminUser.email);
    await recordAuditLog({
      adminUser: req.adminUser,
      action: "setting.update",
      targetType: "SystemSetting",
      targetId: req.params.key,
      metadata: { value: result.value },
      ip: req.ip,
    });
    return result;
  }),
  resetSetting: handle(async (req) => {
    const result = await settingsService.resetSetting(req.params.key);
    await recordAuditLog({
      adminUser: req.adminUser,
      action: "setting.reset",
      targetType: "SystemSetting",
      targetId: req.params.key,
      ip: req.ip,
    });
    return result;
  }),

  // Uploads
  presignUpload: handle((req) => createAdminUploadUrl(req.body)),
};

module.exports = adminController;
