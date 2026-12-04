const { z } = require("zod");

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const slug = (label, max = 120) =>
  z
    .string({ error: `${label} is required` })
    .trim()
    .toLowerCase()
    .min(2, `${label} must be at least 2 characters`)
    .max(max, `${label} must be ${max} characters or fewer`)
    .regex(SLUG_RE, `${label} may only contain lowercase letters, numbers and single hyphens`);

const optionalText = (label, max) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .optional()
    .nullable();

const imageUrl = (label) =>
  z
    .string()
    .trim()
    .max(1000)
    .refine((v) => v === "" || v.startsWith("/") || /^https:\/\/[^\s]+$/i.test(v), {
      message: `${label} must be an https:// URL or a site path`,
    })
    .optional()
    .nullable();

const isoDate = (label) =>
  z
    .string()
    .trim()
    .refine((v) => !Number.isNaN(new Date(v).getTime()), { message: `${label} is not a valid date` })
    .optional()
    .nullable();

// ─── Blog ──────────────────────────────────────────────────────────────────────
const blogFields = {
  title: z.string({ error: "Title is required" }).trim().min(3, "Title must be at least 3 characters").max(200, "Title must be 200 characters or fewer"),
  slug: slug("URL slug"),
  description: z.string().trim().max(400, "Description must be 400 characters or fewer").optional(),
  content: z.string({ error: "Content is required" }).min(20, "Content must be at least 20 characters").max(200000, "Content is too long"),
  category: z.string().trim().min(1, "Category is required").max(60).optional(),
  tags: z
    .array(z.string().trim().min(1).max(40, "Tags must be 40 characters or fewer"))
    .max(15, "A maximum of 15 tags is allowed")
    .transform((tags) => Array.from(new Set(tags.map((t) => t.toLowerCase()))))
    .optional(),
  featuredImage: imageUrl("Featured image"),
  thumbnail: imageUrl("Thumbnail"),
  metaTitle: optionalText("Meta title", 70),
  metaDescription: optionalText("Meta description", 170),
  authorName: z.string().trim().min(2, "Author name must be at least 2 characters").max(80).optional(),
  authorRole: optionalText("Author role", 80),
  status: z.enum(["draft", "published", "scheduled"], { error: "Status must be draft, published or scheduled" }).optional(),
  scheduledAt: isoDate("Scheduled date"),
  publishedAt: isoDate("Publish date"),
};

const createBlogSchema = z.object(blogFields).strict();
const importBlogsSchema = z
  .object({
    posts: z
      .array(
        z
          .object({
            ...Object.fromEntries(Object.entries(blogFields).filter(([k]) => !["status", "scheduledAt", "publishedAt"].includes(k))),
            publishedAt: z
              .string({ error: "Publish date is required" })
              .refine((v) => !Number.isNaN(new Date(v).getTime()), { message: "Publish date is not valid" }),
          })
          .strict()
      )
      .min(1, "Nothing to import")
      .max(200),
  })
  .strict();
const updateBlogSchema = z
  .object(Object.fromEntries(Object.entries(blogFields).map(([k, v]) => [k, v.optional()])))
  .strict();

// ─── Templates ─────────────────────────────────────────────────────────────────
const hexColor = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, "Colors must be a 6-digit hex value like #245FD4");
const templateConfigSchema = z
  .object({
    baseTemplateId: slug("Base design", 80).optional(),
    tag: z.string().trim().max(30).optional(),
    isPopular: z.boolean().optional(),
    isFeatured: z.boolean().optional(),
    isNew: z.boolean().optional(),
    defaults: z
      .object({
        themeColor: hexColor.optional(),
        fontFamily: z.string().trim().max(60).optional(),
        socialIconsStyle: z.enum(["filled", "outline", "circle", "minimal"]).optional(),
        fullName: z.string().trim().max(80).optional(),
        jobTitle: z.string().trim().max(80).optional(),
        companyName: z.string().trim().max(80).optional(),
        tagline: z.string().trim().max(120).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const templateFields = {
  slug: slug("Template ID", 80),
  name: z.string({ error: "Name is required" }).trim().min(2, "Name must be at least 2 characters").max(60, "Name must be 60 characters or fewer"),
  category: z.string().trim().min(1, "Category is required").max(60),
  description: z.string().trim().max(300, "Description must be 300 characters or fewer").optional(),
  thumbnail: imageUrl("Thumbnail"),
  config: templateConfigSchema.optional(),
  isPublished: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10000).optional(),
};
const createTemplateSchema = z.object(templateFields).strict();
const updateTemplateSchema = z
  .object(Object.fromEntries(Object.entries(templateFields).filter(([k]) => k !== "slug").map(([k, v]) => [k, v.optional()])))
  .strict();
const reorderTemplatesSchema = z.object({ order: z.array(z.string().uuid()).min(1).max(500) }).strict();

// ─── Pages ─────────────────────────────────────────────────────────────────────
const sectionId = z.string().trim().min(1).max(60);
const pageSectionSchema = z.discriminatedUnion("type", [
  z.object({ id: sectionId, type: z.literal("heading"), text: z.string().trim().min(1, "Headings cannot be empty").max(200), level: z.enum(["h2", "h3"]).default("h2") }),
  z.object({ id: sectionId, type: z.literal("text"), content: z.string().max(50000, "Text sections are limited to 50,000 characters") }),
  z.object({
    id: sectionId,
    type: z.literal("image"),
    url: z.string().trim().min(1, "Image sections need an image").max(1000).refine((v) => v.startsWith("/") || /^https:\/\/\S+$/i.test(v), "Image must be an https:// URL or a site path"),
    alt: z.string().trim().max(200).default(""),
    caption: z.string().trim().max(300).default(""),
  }),
  z.object({
    id: sectionId,
    type: z.literal("cta"),
    title: z.string().trim().min(1, "Call-to-action title is required").max(120),
    text: z.string().trim().max(400).default(""),
    buttonLabel: z.string().trim().min(1, "Button label is required").max(40),
    buttonUrl: z.string().trim().max(500).refine((v) => v.startsWith("/") || /^https:\/\/\S+$/i.test(v), "Button link must be a site path or https:// URL"),
  }),
  z.object({
    id: sectionId,
    type: z.literal("faq"),
    items: z
      .array(z.object({ question: z.string().trim().min(1, "Questions cannot be empty").max(200), answer: z.string().trim().min(1, "Answers cannot be empty").max(2000) }))
      .min(1, "Add at least one question")
      .max(30),
  }),
]);

const RESERVED_PAGE_SLUGS = new Set(["admin", "api", "login", "signup", "dashboard", "settings", "templates", "blog", "pricing"]);
const pageFields = {
  slug: slug("URL slug", 80).refine((v) => !RESERVED_PAGE_SLUGS.has(v), "This URL slug is reserved"),
  title: z.string({ error: "Title is required" }).trim().min(2, "Title must be at least 2 characters").max(150),
  metaTitle: optionalText("Meta title", 70),
  metaDescription: optionalText("Meta description", 170),
  sections: z.array(pageSectionSchema).max(60, "A page can have at most 60 sections").optional(),
  isPublished: z.boolean().optional(),
};
const createPageSchema = z.object(pageFields).strict();
const updatePageSchema = z.object(Object.fromEntries(Object.entries(pageFields).map(([k, v]) => [k, v.optional()]))).strict();

// ─── Users / teams ─────────────────────────────────────────────────────────────
const updateUserSchema = z
  .object({
    firstName: z.string().trim().min(1, "First name is required").max(60).optional(),
    lastName: z.string().trim().max(60).optional().nullable(),
    companyName: z.string().trim().max(120).optional().nullable(),
  })
  .strict();

const userActionSchema = z
  .object({
    action: z.enum(["suspend", "activate", "verify-email", "grant-pro", "revoke-pro", "revoke-sessions"], { error: "Unknown action" }),
    days: z.number().int().min(1).max(3650).optional(),
  })
  .strict()
  .refine((v) => v.action !== "grant-pro" || v.days !== undefined, { message: "Choose how many days of Pro to grant", path: ["days"] });

const updateTeamSchema = z.object({ memberLimit: z.number().int().min(1, "Must be at least 1").max(1000, "Must be 1000 or less") }).strict();

// ─── Ops ───────────────────────────────────────────────────────────────────────
const upsertAdminSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Enter a valid email address"),
    role: z.enum(["admin", "editor"], { error: "Role must be admin or editor" }),
  })
  .strict();

const markReadSchema = z
  .object({ ids: z.array(z.string().min(1).max(80)).max(200).optional(), all: z.boolean().optional() })
  .strict()
  .refine((v) => v.all || (v.ids && v.ids.length > 0), { message: "Provide notification ids or all: true" });

const preferencesSchema = z
  .object({
    emailDigest: z.boolean().optional(),
    notifySignups: z.boolean().optional(),
    notifyContact: z.boolean().optional(),
    notifyAccountDeletions: z.boolean().optional(),
    defaultListSize: z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]).optional(),
  })
  .strict();

const updateInboxSchema = z.object({ status: z.enum(["new", "in_progress", "resolved"], { error: "Invalid status" }) }).strict();

const linkTarget = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || v.startsWith("/") || /^https:\/\/\S+$/i.test(v), { message: "Link must be a site path like /pricing or an https:// URL" });

const sendUserNotificationSchema = z
  .object({
    title: z.string({ error: "Title is required" }).trim().min(3, "Title must be at least 3 characters").max(80, "Title must be 80 characters or fewer"),
    message: z.string().trim().max(500, "Message must be 500 characters or fewer").default(""),
    link: linkTarget.optional().nullable(),
    linkLabel: z.string().trim().max(30, "Button label must be 30 characters or fewer").optional().nullable(),
    tone: z.enum(["info", "success", "warning", "critical"], { error: "Choose a style" }).default("info"),
    audience: z.enum(["all", "pro", "free", "user"], { error: "Choose who receives it" }),
    userEmail: z.string().trim().toLowerCase().email("Enter a valid email address").optional(),
    expiresInDays: z.union([z.literal(7), z.literal(30), z.literal(90)]).nullable().optional(),
  })
  .strict()
  .refine((v) => v.audience !== "user" || Boolean(v.userEmail), { message: "Enter the email of the user to notify", path: ["userEmail"] });

const settingValueSchema = z.object({ value: z.any() }).strict().refine((v) => v.value !== undefined, { message: "value is required" });

const adminUploadSchema = z
  .object({
    kind: z.enum(["blog", "template", "page"], { error: "kind must be blog, template or page" }),
    contentType: z.enum(["image/jpeg", "image/png", "image/webp"], { error: "Only JPEG, PNG or WebP images are allowed" }),
    size: z.number().int().min(1).max(5 * 1024 * 1024, "Images must be 5MB or smaller"),
  })
  .strict();

const idParamSchema = z.object({ id: z.string().trim().min(1).max(80) });

module.exports = {
  createBlogSchema,
  importBlogsSchema,
  updateBlogSchema,
  createTemplateSchema,
  updateTemplateSchema,
  reorderTemplatesSchema,
  createPageSchema,
  updatePageSchema,
  updateUserSchema,
  userActionSchema,
  updateTeamSchema,
  upsertAdminSchema,
  markReadSchema,
  preferencesSchema,
  updateInboxSchema,
  settingValueSchema,
  sendUserNotificationSchema,
  adminUploadSchema,
  idParamSchema,
};
