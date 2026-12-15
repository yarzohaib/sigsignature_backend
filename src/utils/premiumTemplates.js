const { ForbiddenError } = require("./errors");
const userRepository = require("../repositories/user.repository");

// Keep these design IDs aligned with the Pro entries in the frontend catalog.
const PRO_TEMPLATE_IDS = new Set(["hero-orbit", "hero-centered", "hero-split", "hero-banner"]);

function needsProTemplate(...templateIds) {
  return templateIds.some((id) => typeof id === "string" && PRO_TEMPLATE_IDS.has(id.trim().toLowerCase()));
}

function assertProTemplateAccess(isPro, ...templateIds) {
  if (!isPro && needsProTemplate(...templateIds)) {
    throw new ForbiddenError("This signature template requires a Pro plan.", "PRO_TEMPLATE_REQUIRED");
  }
}

async function checkProTemplateAccess(userId, ...templateIds) {
  if (!needsProTemplate(...templateIds)) return;
  const user = await userRepository.findFirst({ id: userId });
  const isPro = Boolean(user?.proTrialUntil && new Date(user.proTrialUntil).getTime() > Date.now());
  assertProTemplateAccess(isPro, ...templateIds);
}

module.exports = { assertProTemplateAccess, checkProTemplateAccess };
