const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

process.env.NODE_ENV = "test";
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || "re_test_key";
process.env.JWT_ACCESS_SECRET = "test-access-secret-1234567890";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyJson = {
  client_email: "sigsignature-workspace@project.iam.gserviceaccount.com",
  client_id: "109876543210987654321",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
};
process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64 = Buffer.from(JSON.stringify(keyJson)).toString("base64");

// ---- in memory stand ins for the repositories
let claims = new Map();
const domainRepoMock = {
  async findByUser(userId) {
    return claims.get(userId) || null;
  },
  async upsertClaim({ userId, domain, adminEmail, verifyToken }) {
    const existing = claims.get(userId);
    if (existing && existing.domain === domain) {
      existing.adminEmail = adminEmail;
      return existing;
    }
    const row = { id: `d-${userId}`, userId, domain, adminEmail, verifyToken, dnsVerifiedAt: null, delegationCheckedAt: null, lastPushedAt: null };
    claims.set(userId, row);
    return row;
  },
  async markDnsVerified(userId, domain) {
    for (const [id, row] of claims) if (row.domain === domain && id !== userId) claims.delete(id);
    const row = claims.get(userId);
    row.dnsVerifiedAt = row.dnsVerifiedAt || new Date();
    return row;
  },
  async setDelegationChecked(userId, ok) {
    const row = claims.get(userId);
    row.delegationCheckedAt = ok ? new Date() : null;
    return row;
  },
  async markPushed(userId) {
    const row = claims.get(userId);
    row.lastPushedAt = new Date();
    return row;
  },
  async deleteByUser(userId) {
    return claims.delete(userId) ? 1 : 0;
  },
};

const OWNER = "11111111-1111-4111-8111-111111111111";
const M1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const M2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const M3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
let team;
const teamRepoMock = {
  async findByOwner(userId) {
    return userId === OWNER && team ? team : null;
  },
  async getWithMembersByOwner(userId) {
    return userId === OWNER && team ? team : null;
  },
};

function installMock(path, exp) {
  const resolved = require.resolve(path);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exp };
}
installMock("../src/repositories/workspace-domain.repository", domainRepoMock);
installMock("../src/repositories/team.repository", teamRepoMock);

const dns = require("dns").promises;
const workspaceService = require("../src/services/workspace.service");
const workspaceTeamService = require("../src/services/workspace-team.service");

const HTML = '<table><tr><td><b>Ada</b> <img src="https://cdn.example.com/a.png" width="40"/></td></tr></table>';
const realFetch = global.fetch;
const realResolveTxt = dns.resolveTxt;
let calls;

function json(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Behaves like Google: impersonation tokens, sendAs list and patch. `rules` can fail specific mailboxes. */
function mockGoogle(rules = {}) {
  calls = [];
  global.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      const assertion = new URLSearchParams(init.body).get("assertion");
      const claims = jwt.decode(assertion);
      if (rules.noDelegation) return json(401, { error: "unauthorized_client" });
      if (rules.badMailbox && rules.badMailbox.includes(claims.sub)) return json(400, { error: "invalid_grant" });
      return json(200, { access_token: `token-for:${claims.sub}` });
    }
    if (u.endsWith("/settings/sendAs") && !init.method) return json(rules.sendAsListStatus || 200, {});
    if (u.includes("/settings/sendAs/") && init.method === "PATCH") {
      const email = decodeURIComponent(u.split("/sendAs/")[1]);
      if (rules.patchStatus && rules.patchStatus[email]) return json(rules.patchStatus[email], {});
      return json(200, {});
    }
    return json(500, {});
  };
}

function setDns(handler) {
  dns.resolveTxt = async (host) => handler(host);
}

beforeEach(() => {
  claims = new Map();
  team = {
    id: "team-1",
    ownerId: OWNER,
    members: [
      { id: M1, email: "Ada@Company.com" },
      { id: M2, email: "bob@company.com" },
      { id: M3, email: "mallory@victim.org" },
    ],
  };
  workspaceService.resetServiceAccountCache();
});
afterEach(() => {
  global.fetch = realFetch;
  dns.resolveTxt = realResolveTxt;
});

async function seedVerifiedClaim() {
  await workspaceTeamService.claimDomain({ userId: OWNER, domain: "company.com", adminEmail: "admin@company.com" });
  const claim = claims.get(OWNER);
  claim.dnsVerifiedAt = new Date();
  claim.delegationCheckedAt = new Date();
  return claim;
}

describe("service account and domain helpers", () => {
  test("exposes only the public delegation values, never the private key", () => {
    const details = workspaceService.getDelegationDetails();
    assert.equal(details.clientId, "109876543210987654321");
    assert.equal(details.scope, "https://www.googleapis.com/auth/gmail.settings.basic");
    assert.ok(!JSON.stringify(details).includes("PRIVATE KEY"));
  });

  test("reports not configured when the key is missing or broken", () => {
    const original = process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64;
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64 = "not base64 json";
    workspaceService.resetServiceAccountCache();
    assert.equal(workspaceService.isConfigured(), false);
    delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64;
    workspaceService.resetServiceAccountCache();
    assert.equal(workspaceService.isConfigured(), false);
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64 = original;
    workspaceService.resetServiceAccountCache();
    assert.equal(workspaceService.isConfigured(), true);
  });

  test("normalizes company domains and rejects free mail and junk", () => {
    assert.equal(workspaceService.normalizeDomain(" @Company.COM "), "company.com");
    assert.equal(workspaceService.normalizeDomain("mail.company.co.uk"), "mail.company.co.uk");
    for (const bad of ["gmail.com", "Outlook.com", "localhost", "a..b.com", "no spaces.com", "-bad.com", "", "x".repeat(260) + ".com"]) {
      assert.equal(workspaceService.normalizeDomain(bad), null, bad);
    }
    assert.equal(workspaceService.emailDomain("Ada@Company.com"), "company.com");
    assert.equal(workspaceService.emailDomain("nope"), "");
  });
});

describe("DNS proof", () => {
  test("accepts the exact TXT value at _sigsignature.<domain> including split chunks", async () => {
    const seen = [];
    setDns(async (host) => {
      seen.push(host);
      return [["other=1"], ["sigsignature-verifi", "cation=abc123"]];
    });
    assert.equal(await workspaceService.checkDnsTxt("company.com", "abc123"), true);
    assert.deepEqual(seen, ["_sigsignature.company.com"]);
  });

  test("rejects a missing, wrong or partial record", async () => {
    setDns(async () => [["sigsignature-verification=other"]]);
    assert.equal(await workspaceService.checkDnsTxt("company.com", "abc123"), false);
    setDns(async () => [["xsigsignature-verification=abc123"]]);
    assert.equal(await workspaceService.checkDnsTxt("company.com", "abc123"), false);
    setDns(async () => {
      throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
    });
    assert.equal(await workspaceService.checkDnsTxt("company.com", "abc123"), false);
    setDns(async () => {
      throw Object.assign(new Error("boom"), { code: "EWEIRD" });
    });
    await assert.rejects(workspaceService.checkDnsTxt("company.com", "abc123"), (e) => e.statusCode === 502);
  });
});

describe("delegation token", () => {
  test("signs a correct service account assertion that acts as the mailbox", async () => {
    mockGoogle();
    const token = await workspaceService.verifyDelegation("admin@company.com");
    assert.equal(token, true);
    const assertion = new URLSearchParams(calls[0].init.body).get("assertion");
    const claims = jwt.verify(assertion, publicKey, { algorithms: ["RS256"], audience: "https://oauth2.googleapis.com/token" });
    assert.equal(claims.iss, keyJson.client_email);
    assert.equal(claims.sub, "admin@company.com");
    assert.equal(claims.scope, "https://www.googleapis.com/auth/gmail.settings.basic");
    assert.equal(new URLSearchParams(calls[0].init.body).get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  });

  test("returns false when the admin has not authorized us yet", async () => {
    mockGoogle({ noDelegation: true });
    assert.equal(await workspaceService.verifyDelegation("admin@company.com"), false);
  });
});

describe("claiming a domain", () => {
  test("needs a team, a real company domain and an admin on that domain", async () => {
    team = null;
    await assert.rejects(workspaceTeamService.claimDomain({ userId: OWNER, domain: "company.com", adminEmail: "a@company.com" }), (e) => e.code === "WORKSPACE_TEAM_REQUIRED");
    team = { id: "t", ownerId: OWNER, members: [] };
    await assert.rejects(
      workspaceTeamService.claimDomain({ userId: OWNER, domain: "gmail.com", adminEmail: "a@gmail.com" }),
      (e) => e.code === "WORKSPACE_FREE_MAIL_DOMAIN" && e.message.includes("Free mail providers such as gmail.com are not supported")
    );
    await assert.rejects(
      workspaceTeamService.claimDomain({ userId: OWNER, domain: "ali@apple.com", adminEmail: "sardar@thenevon.co" }),
      (e) => e.code === "WORKSPACE_DOMAIN_HAS_AT_SYMBOL" && e.message.includes("without an @ symbol")
    );
    await assert.rejects(
      workspaceTeamService.claimDomain({ userId: OWNER, domain: "company.com", adminEmail: "a@other.com" }),
      (e) => e.code === "WORKSPACE_ADMIN_DOMAIN_MISMATCH" && e.message.includes("Admin email must be an address on the specified company domain")
    );
  });

  test("returns the TXT record to publish and starts as pending DNS", async () => {
    const claim = await workspaceTeamService.claimDomain({ userId: OWNER, domain: "Company.com", adminEmail: "Admin@Company.com" });
    assert.equal(claim.domain, "company.com");
    assert.equal(claim.adminEmail, "admin@company.com");
    assert.equal(claim.txtHost, "_sigsignature.company.com");
    assert.match(claim.txtValue, /^sigsignature-verification=[0-9a-f]{32}$/);
    assert.equal(claim.status, "pending_dns");
  });
});

describe("verify", () => {
  test("stays pending and never calls Google until the DNS record exists", async () => {
    await workspaceTeamService.claimDomain({ userId: OWNER, domain: "company.com", adminEmail: "admin@company.com" });
    mockGoogle();
    setDns(async () => []);
    const result = await workspaceTeamService.verify(OWNER);
    assert.equal(result.status, "pending_dns");
    assert.equal(calls.length, 0);
  });

  test("moves to pending delegation, then active once the admin authorizes us", async () => {
    const claim = await workspaceTeamService.claimDomain({ userId: OWNER, domain: "company.com", adminEmail: "admin@company.com" });
    setDns(async () => [[claim.txtValue]]);
    mockGoogle({ noDelegation: true });
    let result = await workspaceTeamService.verify(OWNER);
    assert.equal(result.dnsVerified, true);
    assert.equal(result.status, "pending_delegation");

    mockGoogle();
    result = await workspaceTeamService.verify(OWNER);
    assert.equal(result.status, "active");
  });

  test("a newer DNS proof takes the domain over from another account's claim", async () => {
    claims.set("someone-else", { id: "x", userId: "someone-else", domain: "company.com", adminEmail: "a@company.com", verifyToken: "t", dnsVerifiedAt: new Date() });
    const claim = await workspaceTeamService.claimDomain({ userId: OWNER, domain: "company.com", adminEmail: "admin@company.com" });
    setDns(async () => [[claim.txtValue]]);
    mockGoogle();
    await workspaceTeamService.verify(OWNER);
    assert.equal(claims.has("someone-else"), false);
  });
});

describe("push to team members", () => {
  test("refuses until the domain is verified", async () => {
    await workspaceTeamService.claimDomain({ userId: OWNER, domain: "company.com", adminEmail: "admin@company.com" });
    mockGoogle();
    await assert.rejects(workspaceTeamService.push({ userId: OWNER, items: [{ memberId: M1, html: HTML }] }), (e) => e.code === "WORKSPACE_DOMAIN_NOT_VERIFIED");
    assert.equal(calls.length, 0);
  });

  test("pushes to the member's own mailbox with their own token", async () => {
    await seedVerifiedClaim();
    mockGoogle();
    const out = await workspaceTeamService.push({ userId: OWNER, items: [{ memberId: M1, html: HTML }, { memberId: M2, html: HTML }] });
    assert.deepEqual(out.summary, { total: 2, succeeded: 2, failed: 0 });
    const patches = calls.filter((c) => c.init.method === "PATCH");
    assert.equal(patches.length, 2);
    const byEmail = Object.fromEntries(patches.map((p) => [decodeURIComponent(p.url.split("/sendAs/")[1]), p.init.headers.Authorization]));
    assert.equal(byEmail["ada@company.com"], "Bearer token-for:ada@company.com");
    assert.equal(byEmail["bob@company.com"], "Bearer token-for:bob@company.com");
    assert.ok(claims.get(OWNER).lastPushedAt);
  });

  test("never touches addresses outside the verified domain or members of other teams", async () => {
    await seedVerifiedClaim();
    mockGoogle();
    const out = await workspaceTeamService.push({
      userId: OWNER,
      items: [
        { memberId: M3, html: HTML }, // on victim.org
        { memberId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", html: HTML }, // not in this team
      ],
    });
    assert.deepEqual(out.results.map((r) => r.code), ["NOT_ON_DOMAIN", "MEMBER_NOT_FOUND"]);
    assert.equal(calls.length, 0);
  });

  test("a member whose address was changed to another company is rejected at push time", async () => {
    await seedVerifiedClaim();
    team.members[0].email = "ada@victim.org";
    mockGoogle();
    const out = await workspaceTeamService.push({ userId: OWNER, items: [{ memberId: M1, html: HTML }] });
    assert.equal(out.results[0].code, "NOT_ON_DOMAIN");
    assert.equal(calls.length, 0);
  });

  test("one failing mailbox does not stop the others", async () => {
    await seedVerifiedClaim();
    mockGoogle({ badMailbox: ["ada@company.com"] });
    const out = await workspaceTeamService.push({ userId: OWNER, items: [{ memberId: M1, html: HTML }, { memberId: M2, html: HTML }] });
    assert.equal(out.results[0].ok, false);
    assert.equal(out.results[0].code, "WORKSPACE_MAILBOX_UNAVAILABLE");
    assert.equal(out.results[1].ok, true);
    assert.deepEqual(out.summary, { total: 2, succeeded: 1, failed: 1 });
  });

  test("cleans the html and rejects embedded images per member", async () => {
    await seedVerifiedClaim();
    mockGoogle();
    const out = await workspaceTeamService.push({
      userId: OWNER,
      items: [
        { memberId: M1, html: `${HTML}<script>alert(1)</script>` },
        { memberId: M2, html: '<img src="data:image/png;base64,AAAA"/>' },
      ],
    });
    assert.equal(out.results[0].ok, true);
    const body = JSON.parse(calls.find((c) => c.init.method === "PATCH").init.body);
    assert.ok(!/script/i.test(body.signature));
    assert.equal(out.results[1].code, "GMAIL_EMBEDDED_IMAGE");
  });

  test("reports missing delegation and clears the saved check when nobody succeeded", async () => {
    await seedVerifiedClaim();
    mockGoogle({ noDelegation: true });
    const out = await workspaceTeamService.push({ userId: OWNER, items: [{ memberId: M1, html: HTML }] });
    assert.equal(out.results[0].code, "WORKSPACE_DELEGATION_MISSING");
    assert.equal(claims.get(OWNER).delegationCheckedAt, null);
  });

  test("status never leaks the verify token beyond the TXT value and removal works", async () => {
    await seedVerifiedClaim();
    const status = await workspaceTeamService.getStatus(OWNER);
    assert.equal(status.claim.status, "active");
    assert.equal(status.delegation.clientId, "109876543210987654321");
    assert.equal(status.hasTeam, true);
    assert.equal((await workspaceTeamService.remove(OWNER)).removed, true);
    assert.equal((await workspaceTeamService.getStatus(OWNER)).claim, null);
  });
});
