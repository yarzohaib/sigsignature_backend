require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
const test = require("node:test");
const assert = require("node:assert/strict");
const klaviyoService = require("../src/services/klaviyo.service");

test("[Klaviyo Marketing & Events Tracking Suite]", async (t) => {
  await t.test("1. klaviyoService exports all required tracking and subscription methods", () => {
    assert.strictEqual(typeof klaviyoService.trackEvent, "function");
    assert.strictEqual(typeof klaviyoService.trackAccountCreated, "function");
    assert.strictEqual(typeof klaviyoService.trackSignatureCreated, "function");
    assert.strictEqual(typeof klaviyoService.trackSignatureUpdated, "function");
    assert.strictEqual(typeof klaviyoService.trackUserActive, "function");
    assert.strictEqual(typeof klaviyoService.subscribeProfile, "function");
    assert.strictEqual(typeof klaviyoService.setFeedbackRating, "function");
  });

  await t.test("2. trackAccountCreated dispatches valid Account Created event structure", async () => {
    const res = await klaviyoService.trackAccountCreated({
      userId: "test_user_id_123",
      email: "test_suite@sigsignature.com",
      firstName: "Alex",
      signupDate: "2026-11-19T09:00:00.000Z",
    });

    assert.ok(res, "Klaviyo response should exist when API key is set");
    assert.strictEqual(res.status, 202);
  });

  await t.test("3. trackSignatureCreated dispatches valid Signature Created event structure", async () => {
    const res = await klaviyoService.trackSignatureCreated({
      email: "test_suite@sigsignature.com",
      signatureId: "sig_suite_abc",
      templateName: "Minimal Clean",
      firstName: "Alex",
    });

    assert.ok(res, "Klaviyo response should exist");
    assert.strictEqual(res.status, 202);
  });

  await t.test("4. trackSignatureUpdated dispatches valid Signature Updated event structure", async () => {
    const res = await klaviyoService.trackSignatureUpdated({
      email: "test_suite@sigsignature.com",
      signatureId: "sig_suite_abc",
      firstName: "Alex",
    });

    assert.ok(res, "Klaviyo response should exist");
    assert.strictEqual(res.status, 202);
  });

  await t.test("5. trackUserActive dispatches valid User Active event with daily unique ID", async () => {
    const res = await klaviyoService.trackUserActive({
      email: "test_suite@sigsignature.com",
      firstName: "Alex",
    });

    assert.ok(res, "Klaviyo response should exist");
    assert.strictEqual(res.status, 202);
  });

  await t.test("6. subscribeProfile subscribes user to list R9WyB4 with email marketing consent", async () => {
    const res = await klaviyoService.subscribeProfile({
      email: "test_suite@sigsignature.com",
      firstName: "Alex",
    });

    assert.ok(res, "Klaviyo response should exist");
    assert.strictEqual(res.status, 202);
  });

  await t.test("7. setFeedbackRating bulk imports feedback_rating property onto profile", async () => {
    const res = await klaviyoService.setFeedbackRating({
      email: "test_suite@sigsignature.com",
      rating: 5,
    });

    assert.ok(res, "Klaviyo response should exist");
    assert.strictEqual(res.status, 202);
  });
});
