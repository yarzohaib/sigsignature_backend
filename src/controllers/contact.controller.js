const mailService = require("../services/mail.service");
const adminOpsService = require("../services/admin-ops.service");

const contactController = {
  /**
   * POST /api/v1/contact
   * Handles public contact form submissions and routes message to support@sigsignature.com
   */
  async submitContactForm(req, res, next) {
    try {
      const { name, email, about, emailClient, message } = req.body;

      // Keep a copy in the Admin Panel inbox (never blocks or fails the submission).
      await adminOpsService.recordContactSubmission({ name, email, about, emailClient, message });

      await mailService.sendContactInquiryEmail({
        name,
        email,
        about,
        emailClient,
        message,
      });

      return res.status(200).json({
        success: true,
        message: "Your message has been sent successfully. We will get back to you shortly.",
      });
    } catch (error) {
      next(error);
    }
  },
};

module.exports = contactController;
