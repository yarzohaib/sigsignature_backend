/**
 * Small hooks that let user-facing flows respect admin settings and feed the admin notification centre.
 * Everything here is non-blocking except `assertSignupsOpen`, which intentionally rejects new accounts.
 */
const { ForbiddenError } = require("../../utils/errors");
const { notifyAdmins } = require("./db");

function settings() {
  // Lazy require avoids a load-order cycle (settings.service -> admin/db).
  return require("../settings.service");
}

async function assertSignupsOpen() {
  const open = await settings().getSetting("auth.signupsEnabled");
  if (open === false) {
    throw new ForbiddenError("New sign-ups are temporarily paused. Please try again later.", "SIGNUPS_DISABLED");
  }
}

function onUserSignup(user, method = "email") {
  (async () => {
    if ((await settings().getSetting("admin.notifyOnSignup")) === false) return;
    const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.email;
    await notifyAdmins({
      type: "user.signup",
      title: `New sign-up: ${name}`,
      message: `${user.email} registered with ${method === "email" ? "email & password" : method}.`,
      link: `/admin/users/${user.id}`,
    });
  })().catch(() => {});
}

function onAccountDeleted(user) {
  notifyAdmins({
    type: "user.account_deleted",
    severity: "warning",
    title: "A user deleted their account",
    message: `${user.email} permanently deleted their account.`,
  }).catch(() => {});
}

async function getSignatureLimit() {
  return settings().getSetting("limits.signaturesPerUser");
}

async function getFreeTeamMemberLimit() {
  return settings().getSetting("limits.teamMembersFree");
}

module.exports = {
  assertSignupsOpen,
  onUserSignup,
  onAccountDeleted,
  getSignatureLimit,
  getFreeTeamMemberLimit,
};
