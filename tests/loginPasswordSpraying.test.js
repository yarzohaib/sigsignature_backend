const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const {
  MemoryStore,
  setStore,
  loginLimiter,
  LOGIN_IP_FAILURES_MAX,
} = require("../src/middleware/rateLimiter.middleware");

function createMockRes() {
  const headers = {};
  const listeners = {};
  return {
    statusCode: 200,
    headers,
    body: null,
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
}

describe("Login IP-Level Password Spraying & Header Alignment", () => {
  beforeEach(() => {
    setStore(new MemoryStore());
  });

  it("blocks password spraying across multiple emails from the same IP with 429", async () => {
    const attackerIp = "203.0.113.42";

    // Simulate failed logins across different emails from the same IP
    for (let i = 0; i < LOGIN_IP_FAILURES_MAX; i++) {
      const req = {
        body: { email: `victim${i}@company.com` },
        ip: attackerIp,
        headers: {},
        socket: {},
      };
      const res = createMockRes();
      let nextCalled = false;
      await loginLimiter(req, res, () => {
        nextCalled = true;
        res.statusCode = 401;
        res.emit("finish");
      });
      assert.equal(nextCalled, true);
    }

    // Next attempt with a brand new email from the same IP must be blocked with 429
    const sprayedReq = {
      body: { email: "new-target@company.com" },
      ip: attackerIp,
      headers: {},
      socket: {},
    };
    const sprayedRes = createMockRes();
    let nextCalled = false;
    await loginLimiter(sprayedReq, sprayedRes, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(sprayedRes.statusCode, 429);
    assert.equal(sprayedRes.body.code, "LOGIN_RATE_LIMITED");
    assert.equal(sprayedRes.headers["X-RateLimit-Remaining"], 0);

    // Verify Retry-After aligns with X-RateLimit-Reset
    const nowSec = Math.floor(Date.now() / 1000);
    const retryAfter = Number(sprayedRes.headers["Retry-After"]);
    const resetSec = Number(sprayedRes.headers["X-RateLimit-Reset"]);
    assert.ok(retryAfter > 0, "Retry-After should be positive");
    assert.ok(
      Math.abs(nowSec + retryAfter - resetSec) <= 2,
      `Retry-After (${retryAfter}s) should align with X-RateLimit-Reset (${resetSec})`
    );
  });

  it("does not block a different IP when one IP is rate-limited", async () => {
    for (let i = 0; i < LOGIN_IP_FAILURES_MAX; i++) {
      const req = {
        body: { email: `victim${i}@company.com` },
        ip: "203.0.113.42",
        headers: {},
        socket: {},
      };
      const res = createMockRes();
      await loginLimiter(req, res, () => {
        res.statusCode = 401;
        res.emit("finish");
      });
    }

    const cleanReq = {
      body: { email: "legit@company.com" },
      ip: "198.51.100.10",
      headers: {},
      socket: {},
    };
    const cleanRes = createMockRes();
    let nextCalled = false;
    await loginLimiter(cleanReq, cleanRes, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(cleanRes.statusCode, 200);
  });
});
