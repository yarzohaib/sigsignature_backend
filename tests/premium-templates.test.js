const assert = require("node:assert/strict");
const { test } = require("node:test");

const freeId = "free-user";
const proId = "pro-user";
const premium = { id: "premium-signature", name: "Orbit", templateId: "hero-orbit", data: { templateId: "hero-orbit" } };
const standard = { id: "free-signature", name: "Classic", templateId: "classic-letterhead", data: {} };

function mockModule(path, exports) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

mockModule("../src/repositories/user.repository", {
  findFirst: async ({ id }) => id === proId ? { proTrialUntil: new Date(Date.now() + 60_000) } : {},
});
mockModule("../src/repositories/signature.repository", {
  lifetimeCountByUser: async () => 0,
  create: async (data) => ({ id: "new-signature", ...data }),
  findByIdForUser: async (id) => [standard, premium].find((item) => item.id === id),
  update: async (id, userId, data) => ({ id, userId, ...data }),
});
mockModule("../src/services/upload.service", {});
mockModule("../src/services/klaviyo.service", {});
mockModule("../src/services/mail.service", {});
mockModule("../src/services/admin/hooks", {
  getSignatureLimit: async () => 3,
  getFreeTeamMemberLimit: async () => 3,
});
mockModule("../src/repositories/team.repository", {
  findByOwner: async () => null,
  createTeam: async (data) => data,
});

const signatures = require("../src/services/signature.service");
const teams = require("../src/services/team.service");
const proRequired = { statusCode: 403, code: "PRO_TEMPLATE_REQUIRED" };

test("free accounts cannot save any premium design by template ID or nested design ID", async () => {
  for (const templateId of ["hero-orbit", "hero-centered", "hero-split", "hero-banner"]) {
    await assert.rejects(signatures.create(freeId, { ...premium, templateId, data: {} }), proRequired);
    await assert.rejects(signatures.create(freeId, { ...standard, data: { templateId } }), proRequired);
  }
  assert.equal((await signatures.create(freeId, standard)).templateId, standard.templateId);
});

test("editing, duplicating, and copying premium designs into a team require Pro", async () => {
  await assert.rejects(signatures.update(standard.id, freeId, { data: { templateId: premium.templateId } }), proRequired);
  await assert.rejects(signatures.update(premium.id, freeId, { name: "Renamed" }), proRequired);
  await assert.rejects(signatures.duplicate(premium.id, freeId), proRequired);
  await assert.rejects(teams.createFromSignature(freeId, { signatureId: premium.id }), proRequired);
});

test("an active Pro account can save, edit, duplicate, and use a premium team template", async () => {
  assert.equal((await signatures.create(proId, premium)).templateId, premium.templateId);
  assert.equal((await signatures.update(standard.id, proId, { templateId: premium.templateId })).templateId, premium.templateId);
  assert.equal((await signatures.duplicate(premium.id, proId)).templateId, premium.templateId);
  assert.equal((await teams.createFromSignature(proId, { signatureId: premium.id })).templateId, premium.templateId);
});
