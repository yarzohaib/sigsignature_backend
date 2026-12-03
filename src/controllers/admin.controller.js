const adminService = require("../services/admin.service");

const adminController = {
  async getStats(req, res, next) {
    try {
      const data = await adminService.getDashboardStats();
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async listUsers(req, res, next) {
    try {
      const data = await adminService.listUsers(req.query);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async getUser(req, res, next) {
    try {
      const data = await adminService.getUserById(req.params.id);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async updateUser(req, res, next) {
    try {
      const data = await adminService.updateUser(req.params.id, req.body);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async deleteUser(req, res, next) {
    try {
      const data = await adminService.deleteUser(req.params.id);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async listSignatures(req, res, next) {
    try {
      const data = await adminService.listSignatures(req.query);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async deleteSignature(req, res, next) {
    try {
      const data = await adminService.deleteSignature(req.params.id);
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },
};

module.exports = adminController;
