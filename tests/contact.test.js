const { test, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../src/app");
const mailService = require("../src/services/mail.service");

function mockRequest(app, method, url, body = {}, ip = "127.0.0.1") {
  return new Promise((resolve) => {
    const req = {
      method,
      url,
      headers: {
        "content-type": "application/json",
      },
      ip,
      socket: { remoteAddress: ip },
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
  const validForm = {
    name: "Jane Doe",
    email: "jane.doe@example.com",
    about: "Technical support",
    message: "Hello Sig Signature team, please see the attached screenshot of my signature rendering issue.",
  };
  const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-body")]);
  const PDF_BYTES = Buffer.from("%PDF-1.7\nfake pdf body");
  const JPG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpg-body")]);

  for (const [i, [contentType, filename, bytes]] of [
    ["image/png", "screenshot.png", PNG_BYTES],
    ["application/pdf", "invoice.pdf", PDF_BYTES],
    ["image/jpeg", "photo.jpg", JPG_BYTES],
  ].entries()) {
    test(`Includes a ${contentType} attachment in the inquiry email`, async () => {
      const res = await mockRequest(
        app,
        "POST",
        "/api/v1/contact",
        { ...validForm, attachment: { filename, contentType, content: bytes.toString("base64") } },
        `10.0.1.${i + 1}`
      );

      assert.equal(res.status, 200);
      assert.equal(capturedEmail.attachments.length, 1);
      const [sent] = capturedEmail.attachments;
      assert.equal(sent.filename, filename);
      assert.equal(sent.contentType, contentType);
      assert.deepEqual(Buffer.from(sent.content, "base64"), bytes);
      assert.match(capturedEmail.text, new RegExp(`Attachment: ${filename.replace(".", "\\.")}`));
    });
  }

  test("Sends no attachments when none is provided", async () => {
    const res = await mockRequest(app, "POST", "/api/v1/contact", validForm, "10.0.2.1");
    assert.equal(res.status, 200);
    assert.equal(capturedEmail.attachments, undefined);
  });

  test("Rejects an attachment whose bytes do not match its declared type", async () => {
    const res = await mockRequest(
      app,
      "POST",
      "/api/v1/contact",
      { ...validForm, attachment: { filename: "fake.png", contentType: "image/png", content: PDF_BYTES.toString("base64") } },
      "10.0.2.2"
    );
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(capturedEmail, null);
  });

  test("Rejects unsupported attachment types", async () => {
    const res = await mockRequest(
      app,
      "POST",
      "/api/v1/contact",
      { ...validForm, attachment: { filename: "a.gif", contentType: "image/gif", content: PNG_BYTES.toString("base64") } },
      "10.0.2.3"
    );
    assert.equal(res.status, 400);
    assert.equal(capturedEmail, null);
  });

  test("Strips path segments from the attachment file name", async () => {
    const res = await mockRequest(
      app,
      "POST",
      "/api/v1/contact",
      { ...validForm, attachment: { filename: "../../etc/shot.png", contentType: "image/png", content: PNG_BYTES.toString("base64") } },
      "10.0.2.4"
    );
    assert.equal(res.status, 200);
    assert.equal(capturedEmail.attachments[0].filename, "shot.png");
  });
});
