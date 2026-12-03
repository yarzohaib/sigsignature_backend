const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const signatureController = require("../src/controllers/signature.controller");
const { teamController } = require("../src/controllers/team.controller");
const signatureService = require("../src/services/signature.service");
const teamService = require("../src/services/team.service");

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
  return res;
}

describe("Tier-Aware Quota Metadata (/signatures & /team)", () => {
  const origList = signatureService.list;
  const origLifetimeCount = signatureService.lifetimeCount;
  const origIsProUser = signatureService.isProUser;
  const origGetByOwner = teamService.getByOwner;

  afterEach(() => {
    signatureService.list = origList;
    signatureService.lifetimeCount = origLifetimeCount;
    signatureService.isProUser = origIsProUser;
    teamService.getByOwner = origGetByOwner;
  });

  it("GET /api/v1/signatures returns limit: null and isUnlimited: true for active Pro Trial account", async () => {
    const fakeSigs = Array.from({ length: 9 }, (_, i) => ({
      id: `sig-${i}`,
      name: `Sig ${i}`,
      templateId: "modern-dark",
      templateVersion: 1,
      data: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

    signatureService.list = async () => fakeSigs;
    signatureService.lifetimeCount = async () => 10;
    signatureService.isProUser = async () => true;

    const req = { user: { id: "pro-user-1" } };
    const res = createMockRes();
    await signatureController.list(req, res, (err) => {
      throw err;
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.deepEqual(res.body.meta, {
      total: 9,
      lifetimeCreated: 10,
      limit: null,
      isUnlimited: true,
    });
  });

  it("GET /api/v1/signatures returns limit: 3 and isUnlimited: false for Free account", async () => {
    signatureService.list = async () => [];
    signatureService.lifetimeCount = async () => 2;
    signatureService.isProUser = async () => false;

    const req = { user: { id: "free-user-1" } };
    const res = createMockRes();
    await signatureController.list(req, res, (err) => {
      throw err;
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.meta, {
      total: 0,
      lifetimeCreated: 2,
      limit: 3,
      isUnlimited: false,
    });
  });

  it("GET /api/v1/team returns limit: null and isUnlimited: true for active Pro Trial account", async () => {
    teamService.getByOwner = async () => ({
      id: "team-1",
      ownerId: "pro-user-1",
      name: "Pro Team",
      kind: "template",
      templateId: "modern-dark",
      templateVersion: 1,
      data: {},
      memberLimit: 3,
      createdAt: new Date(),
      updatedAt: new Date(),
      members: [],
    });
    signatureService.isProUser = async () => true;

    const req = { user: { id: "pro-user-1" } };
    const res = createMockRes();
    await teamController.getTeam(req, res, (err) => {
      throw err;
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.meta, {
      limit: null,
      isUnlimited: true,
    });
  });

  it("GET /api/v1/team returns limit: 3 and isUnlimited: false for Free account", async () => {
    teamService.getByOwner = async () => null;
    signatureService.isProUser = async () => false;

    const req = { user: { id: "free-user-1" } };
    const res = createMockRes();
    await teamController.getTeam(req, res, (err) => {
      throw err;
    });

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.meta, {
      limit: 3,
      isUnlimited: false,
    });
  });
});
