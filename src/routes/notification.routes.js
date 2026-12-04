const express = require("express");
const { z } = require("zod");
const { authenticate } = require("../middleware/auth.middleware");
const { validate } = require("../middleware/validate.middleware");
const { createRateLimiter } = require("../middleware/rateLimiter.middleware");
const userNotifications = require("../services/userNotification.service");

/**
 * Notifications for the signed-in user (dashboard bell).
 */
const router = express.Router();

const limiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  prefix: "user-notifications",
  keyGenerator: (req) => req.user?.sub || req.ip,
});

const markReadSchema = z
  .object({ ids: z.array(z.string().min(1).max(80)).max(100).optional(), all: z.boolean().optional() })
  .strict()
  .refine((v) => v.all || (v.ids && v.ids.length > 0), { message: "Provide notification ids or all: true" });

router.use(authenticate);
router.use(limiter);

router.get("/", async (req, res, next) => {
  try {
    res.json({ success: true, data: await userNotifications.listForUser(req.user.sub, req.query) });
  } catch (err) {
    next(err);
  }
});

router.post("/read", validate(markReadSchema), async (req, res, next) => {
  try {
    res.json({ success: true, data: await userNotifications.markReadForUser(req.user.sub, req.body) });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
