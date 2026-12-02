const express = require("express");
const referralController = require("../controllers/referral.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { tieredApiLimiter } = require("../middleware/rateLimiter.middleware");

const router = express.Router();

router.use(authenticate);
router.use(tieredApiLimiter);

router.get("/", referralController.getReferralInfo);
router.post("/invite", referralController.sendInvite);

module.exports = router;
