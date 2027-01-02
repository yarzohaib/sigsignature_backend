const mailService = require("../services/mail.service");
const adminOpsService = require("../services/admin-ops.service");
const { BadRequestError } = require("../utils/errors");
const { CONTACT_ATTACHMENT_MAX_BYTES } = require("../validators/contact.validator");

// The file's first bytes must match its declared type, so a renamed file is rejected.
const SIGNATURES = {
  "image/png": { bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], exts: [".png"] },
  "image/jpeg": { bytes: [0xff, 0xd8, 0xff], exts: [".jpg", ".jpeg"] },
  "application/pdf": { bytes: [0x25, 0x50, 0x44, 0x46, 0x2d], exts: [".pdf"] }, // %PDF-
};

/** Decodes and checks the optional attachment; throws a 400 rather than dropping it. */
function decodeAttachment(attachment) {
  if (!attachment) return null;
  const sig = SIGNATURES[attachment.contentType];
  const content = Buffer.from(attachment.content, "base64");

  if (content.length === 0) throw new BadRequestError("The attached file is empty.", "ATTACHMENT_INVALID");
  if (content.length > CONTACT_ATTACHMENT_MAX_BYTES) {
    throw new BadRequestError("The attached file exceeds the 10 MB limit.", "ATTACHMENT_TOO_LARGE");
  }
  if (!sig.bytes.every((b, i) => content[i] === b)) {
    throw new BadRequestError("The attached file does not match its type. Attach a PNG, JPG or PDF.", "ATTACHMENT_INVALID");
  }

  // Strip path parts and control characters; keep the original name otherwise.
  let filename = attachment.filename.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"]/g, "").trim();
  const lower = filename.toLowerCase();
  if (!sig.exts.some((ext) => lower.endsWith(ext))) filename = `${filename || "attachment"}${sig.exts[0]}`;

  return { filename, content, contentType: attachment.contentType };
}

const contactController = {
  /**
   * POST /api/v1/contact
   * Handles public contact form submissions and routes message to support@sigsignature.com
   */
  async submitContactForm(req, res, next) {
    try {
      const { name, email, about, emailClient, message } = req.body;
      const attachment = decodeAttachment(req.body.attachment);

      // Keep a copy in the Admin Panel inbox (never blocks or fails the submission).
      await adminOpsService.recordContactSubmission({ name, email, about, emailClient, message });

      await mailService.sendContactInquiryEmail({
        name,
        email,
        about,
        emailClient,
        message,
        attachment,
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
