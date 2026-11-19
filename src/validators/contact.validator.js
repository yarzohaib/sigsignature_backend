const { z } = require("zod");
const { plainTextString } = require("../utils/plainText");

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
});

module.exports = {
  contactMessageSchema,
};
