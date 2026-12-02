const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  MemoryStore,
  setStore,
  loginLimiter,
  signupLimiter,
  generalAuthLimiter,
  tieredApiLimiter,
  LOGIN_IP_FAILURES_MAX,
} = require("../src/middleware/rateLimiter.middleware");
const errorHandler = require("../src/middleware/errorHandler.middleware");

function createMockRes() {
  const headers = {};
  const listeners = {};
  const res = {
    statusCode: 200,
    headers,
    body: null,
    headersSent: false,
    setHeader(k, v) {
      headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
    on(event, fn) {
      listeners[event] = listeners[event] || [];
      listeners[event].push(fn);
    },
    emit(event) {
      (listeners[event] || []).forEach((fn) => fn());
    },
  };
  return res;
}

describe("Backend Stress, Rate-Limiting & Security Hardening", () => {
  beforeEach(() => {
    setStore(new MemoryStore());
  });

  it("z8tvbhz1d6: signature & team controllers return tier-aware quota metadata (limit: null, isUnlimited: true for Pro)", () => {
    const sigCtrl = fs.readFileSync(
      path.resolve(__dirname, "../src/controllers/signature.controller.js"),
      "utf-8"
    );
    const teamCtrl = fs.readFileSync(
      path.resolve(__dirname, "../src/controllers/team.controller.js"),
      "utf-8"
    );
    assert.ok(sigCtrl.includes("isProUser"), "signature.controller should check isProUser");
    assert.ok(sigCtrl.includes("isUnlimited: isPro"), "signature.controller should return isUnlimited");
    assert.ok(teamCtrl.includes("isProUser"), "team.controller should check isProUser");
    assert.ok(teamCtrl.includes("isUnlimited: isPro"), "team.controller should return isUnlimited");
  });

  it("z8tvbhz1d5: auth.service implements refresh-token reuse grace window", () => {
    const authSvc = fs.readFileSync(
      path.resolve(__dirname, "../src/services/auth.service.js"),
      "utf-8"
    );
    assert.ok(authSvc.includes("REFRESH_GRACE_WINDOW_MS"), "auth.service should define REFRESH_GRACE_WINDOW_MS");
    assert.ok(authSvc.includes("getRecentRefresh"), "auth.service should check getRecentRefresh");
  });

  it("z8tvbhz1d4: tieredApiLimiter enforces 240 reads/min and 60 writes/min with RateLimit headers", async () => {
    const reqGet = { method: "GET", user: { id: "u1" }, headers: {}, socket: {} };
    const resGet = createMockRes();
    let nextCalled = false;
    await tieredApiLimiter(reqGet, resGet, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(resGet.headers["X-RateLimit-Limit"], 240);

    const reqPost = { method: "POST", user: { id: "u1" }, headers: {}, socket: {} };
    const resPost = createMockRes();
    let postNext = false;
    await tieredApiLimiter(reqPost, resPost, () => {
      postNext = true;
    });
    assert.equal(postNext, true);
    assert.equal(resPost.headers["X-RateLimit-Limit"], 60);
  });

  it("z8tvbhz1d3: loginLimiter blocks IP-level password spraying across different emails", async () => {
    for (let i = 0; i < LOGIN_IP_FAILURES_MAX; i++) {
      const req = {
        body: { email: `spray${i}@example.com` },
        ip: "10.0.0.55",
        headers: {},
        socket: {},
      };
      const res = createMockRes();
      await loginLimiter(req, res, () => {
        res.statusCode = 401;
        res.emit("finish");
      });
    }

    const blockedReq = {
      body: { email: "another@example.com" },
      ip: "10.0.0.55",
      headers: {},
      socket: {},
    };
    const blockedRes = createMockRes();
    let nextCalled = false;
    await loginLimiter(blockedReq, blockedRes, () => {
      nextCalled = true;
    });
    assert.equal(nextCalled, false);
    assert.equal(blockedRes.statusCode, 429);
    assert.equal(blockedRes.body.code, "LOGIN_RATE_LIMITED");
  });

  it("z8tvbhz1d2: separate rate-limit store prefixes prevent cross-route counter exhaustion", async () => {
    const req = { ip: "10.0.0.99", headers: {}, socket: {} };
    const res1 = createMockRes();
    const res2 = createMockRes();
    await generalAuthLimiter(req, res1, () => {});
    await signupLimiter(req, res2, () => {});
    assert.equal(res1.headers["X-RateLimit-Remaining"], 179);
    assert.equal(res2.headers["X-RateLimit-Remaining"], 29);
  });

  it("z8tvbhz1d1: errorHandler returns clean JSON 413 on entity.too.large and app.js guards deep JSON", () => {
    const res = createMockRes();
    const err = { type: "entity.too.large", status: 413 };
    errorHandler(err, {}, res, () => {});
    assert.equal(res.statusCode, 413);
    assert.equal(res.body.code, "PAYLOAD_TOO_LARGE");

    const appJs = fs.readFileSync(path.resolve(__dirname, "../src/app.js"), "utf-8");
    assert.ok(appJs.includes('limit: "100kb"'), "app.js should set express.json limit to 100kb");
    assert.ok(appJs.includes("JSON_DEPTH_EXCEEDED"), "app.js should guard against deep JSON nesting");
  });
});
