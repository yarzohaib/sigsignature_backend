const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../src/app");
const mailService = require("../src/services/mail.service");

function mockRequest(app, method, url, body = {}) {
  return new Promise((resolve) => {
    const req = {
      method,
      url,
      headers: {
        "content-type": "application/json",
      },
      ip: "127.0.0.1",
      socket: { remoteAddress: "127.0.0.1" },
      body,
    };

    let statusCode = 200;
    let responseBody = null;
    const resHeaders = {};

    const res = {
      statusCode: 200,
      setHeader(k, v) {
        resHeaders[k.toLowerCase()] = String(v);
      },
      getHeader(k) {
        return resHeaders[k.toLowerCase()];
      },
      removeHeader(k) {
        delete resHeaders[k.toLowerCase()];
      },
      status(code) {
        statusCode = code;
        return this;
      },
      json(data) {
        responseBody = data;
        resolve({ status: statusCode, body: responseBody, headers: resHeaders });
        return this;
      },
      send(data) {
        responseBody = data;
        resolve({ status: statusCode, body: responseBody, headers: resHeaders });
        return this;
      },
    };

    app.handle(req, res);
  });
}

describe("Contact Us API Endpoint Suite", () => {
  let capturedEmail = null;
  const originalSendEmail = mailService.sendEmail;

  beforeEach(() => {
    capturedEmail = null;
    mailService.sendEmail = async (params) => {
      capturedEmail = params;
      return { success: true, messageId: "msg_test_contact" };
    };
  });

  afterEach(() => {
    mailService.sendEmail = originalSendEmail;
  });

  test("Rejects contact form submission with missing required fields", async () => {
    const res = await mockRequest(app, "POST", "/api/v1/contact", {
      name: "",
      email: "not-an-email",
      message: "Short",
    });

    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(capturedEmail, null);
  });

  test("Rejects contact form submission with message shorter than 50 chars", async () => {
    const res = await mockRequest(app, "POST", "/api/v1/contact", {
      name: "Alice",
      email: "alice@example.com",
      message: "This is a short message under 50 chars.",
    });

    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(capturedEmail, null);
  });

  test("Successfully submits contact form and dispatches email to support@sigsignature.com", async () => {
    const res = await mockRequest(app, "POST", "/api/v1/contact", {
      name: "Jane Doe",
      email: "jane.doe@example.com",
      about: "Technical support",
      emailClient: "Microsoft Outlook (Desktop)",
      message: "Hello Sig Signature team, I need help setting up my HTML signature on Outlook for Mac. Could you please advise?",
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.match(res.body.message, /sent successfully/i);

    assert.notEqual(capturedEmail, null);
    assert.equal(capturedEmail.to, "support@sigsignature.com");
    assert.equal(capturedEmail.replyTo, "jane.doe@example.com");
    assert.match(capturedEmail.subject, /Technical support/);
    assert.match(capturedEmail.subject, /Jane Doe/);
    assert.match(capturedEmail.html, /Jane Doe/);
    assert.match(capturedEmail.html, /jane\.doe@example\.com/);
    assert.match(capturedEmail.html, /Microsoft Outlook \(Desktop\)/);
    assert.match(capturedEmail.text, /jane\.doe@example\.com/);
  });
});
