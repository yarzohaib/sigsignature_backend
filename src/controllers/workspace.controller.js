const workspaceTeamService = require("../services/workspace-team.service");

function userIdOf(req) {
  return req.user.id || req.user.sub;
}

const workspaceController = {
  /** GET /api/v1/workspace */
  async status(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await workspaceTeamService.getStatus(userIdOf(req)) });
    } catch (error) {
      next(error);
    }
  },

  /** POST /api/v1/workspace/domain */
  async claimDomain(req, res, next) {
    try {
      const data = await workspaceTeamService.claimDomain({
        userId: userIdOf(req),
        domain: req.body.domain,
        adminEmail: req.body.adminEmail,
      });
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  /** POST /api/v1/workspace/verify */
  async verify(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await workspaceTeamService.verify(userIdOf(req)) });
    } catch (error) {
      next(error);
    }
  },

  /** POST /api/v1/workspace/push */
  async push(req, res, next) {
    try {
      const data = await workspaceTeamService.push({ userId: userIdOf(req), items: req.body.items });
      return res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  /** DELETE /api/v1/workspace */
  async remove(req, res, next) {
    try {
      return res.status(200).json({ success: true, data: await workspaceTeamService.remove(userIdOf(req)) });
    } catch (error) {
      next(error);
    }
  },
};

module.exports = workspaceController;
