const { z } = require("zod");
const { plainTextString } = require("../utils/plainText");

const CONTACT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB, matches the form
const CONTACT_ATTACHMENT_TYPES = ["image/png", "image/jpeg", "application/pdf"];
// Base64 grows data by 4/3; allow for padding.
const CONTACT_ATTACHMENT_MAX_BASE64 = Math.ceil(CONTACT_ATTACHMENT_MAX_BYTES / 3) * 4;

const contactAttachmentSchema = z.object({
  filename: z
    .string({ error: "Attachment file name is required" })
    .trim()
    .min(1, "Attachment file name is required")
    .max(255, "Attachment file name is too long"),
  contentType: z.enum(CONTACT_ATTACHMENT_TYPES, {
    error: "Attachments must be PNG, JPG or PDF files",
  }),
  content: z
    .string({ error: "Attachment content is required" })
    .min(1, "Attachment is empty")
    .max(CONTACT_ATTACHMENT_MAX_BASE64, "Attachment exceeds the 10 MB limit")
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Attachment content is not valid base64"),
});

const contactMessageSchema = z.object({
  name: plainTextString({
    max: 100,
    required: true,
    error: "Your name is required",
  }),
  email: z
    .string({ error: "Email address is required" })
    .trim()
    .toLowerCase()
    .email("Please provide a valid email address")
    .max(255, "Email address is too long"),
  about: plainTextString({
    max: 100,
    required: false,
    error: "Topic is invalid",
  }).optional().default("General enquiry"),
  emailClient: plainTextString({
    max: 100,
    required: false,
    error: "Email client is invalid",
  }).optional().default(""),
  message: plainTextString({
    max: 5000,
    required: true,
    error: "Message is required",
  }).refine((val) => val.trim().length >= 50, {
    message: "Message must be at least 50 characters long",
  }),
  attachment: contactAttachmentSchema.optional(),
});

module.exports = {
  contactMessageSchema,
  CONTACT_ATTACHMENT_MAX_BYTES,
};
