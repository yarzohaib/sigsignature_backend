const { z } = require("zod");

const claimDomainSchema = z
  .object({
    domain: z.string().trim().min(4).max(253),
    adminEmail: z.string().trim().email().max(254),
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
