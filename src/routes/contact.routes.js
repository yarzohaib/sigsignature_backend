const express = require("express");
const contactController = require("../controllers/contact.controller");
const { validate } = require("../middleware/validate.middleware");
const { createRateLimiter } = require("../middleware/rateLimiter.middleware");
const { contactMessageSchema } = require("../validators/contact.validator");

const router = express.Router();

// Rate limiter: Max 5 contact submissions per 15 minutes per IP
const contactLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Too many contact requests from this IP. Please try again after 15 minutes.",
});

/**
 * @route   POST /api/v1/contact
 * @desc    Submit public contact form
 * @access  Public
 */
router.post(
  "/",
  contactLimiter,
  validate(contactMessageSchema),
  contactController.submitContactForm
);

module.exports = router;
