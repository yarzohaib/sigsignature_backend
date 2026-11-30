const { z } = require("zod");

const claimDomainSchema = z
  .object({
    domain: z
      .string({ invalid_type_error: "Enter a valid company domain (for example: company.com)." })
      .trim()
      .min(4, "Please enter a valid company domain, such as company.com")
      .max(253, "Company domain name is too long"),
    adminEmail: z
      .string({ invalid_type_error: "Enter your Workspace admin email." })
      .trim()
      .email("Enter a valid admin email address, such as admin@company.com")
      .max(254, "Admin email address is too long"),
  })
  .strict();

const pushWorkspaceSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            memberId: z.string().uuid("Invalid member id"),
            html: z.string().min(20, "Signature HTML is too short").max(60000, "Signature HTML is too large"),
          })
          .strict()
      )
      .min(1)
      .max(25),
  })
  .strict();

module.exports = { claimDomainSchema, pushWorkspaceSchema };
