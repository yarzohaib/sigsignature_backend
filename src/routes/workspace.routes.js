const express = require("express");
const workspaceController = require("../controllers/workspace.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { validate } = require("../middleware/validate.middleware");
const { createRateLimiter } = require("../middleware/rateLimiter.middleware");
const { claimDomainSchema, pushWorkspaceSchema } = require("../validators/workspace.validator");

const router = express.Router();

const perUser = (prefix) => (req) => `${prefix}:${req.user?.id || req.user?.sub || req.ip}`;

const claimLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: "Too many domain changes. Please try again later.",
  code: "WORKSPACE_RATE_LIMITED",
  keyGenerator: perUser("ws:claim"),
});

const removeLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "Too many workspace removal attempts. Please try again later.",
  code: "WORKSPACE_RATE_LIMITED",
  keyGenerator: perUser("ws:remove"),
});

const verifyLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "Too many verification attempts. Please wait a few minutes and try again.",
  code: "WORKSPACE_RATE_LIMITED",
  keyGenerator: perUser("ws:verify"),
});

const pushLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "Too many Workspace pushes. Please try again later.",
  code: "WORKSPACE_RATE_LIMITED",
  keyGenerator: perUser("ws:push"),
});

// Everything here requires a signed in team owner
router.use(authenticate);

router.get("/", workspaceController.status);
router.post("/domain", claimLimiter, validate(claimDomainSchema), workspaceController.claimDomain);
router.post("/verify", verifyLimiter, workspaceController.verify);
router.post("/push", pushLimiter, validate(pushWorkspaceSchema), workspaceController.push);
router.delete("/", removeLimiter, workspaceController.remove);

module.exports = router;
