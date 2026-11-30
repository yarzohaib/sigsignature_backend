const crypto = require("crypto");
const dns = require("dns").promises;
const jwt = require("jsonwebtoken");
const gmailService = require("./gmail.service");
const { AppError, BadGatewayError } = require("../utils/errors");

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1";
const DELEGATION_SCOPE = gmailService.GMAIL_SCOPE; // https://www.googleapis.com/auth/gmail.settings.basic
const TXT_HOST_PREFIX = "_sigsignature";
const TXT_VALUE_PREFIX = "sigsignature-verification=";

// Consumer mail domains can never be claimed as a company domain
const BLOCKED_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me",
  "protonmail.com", "pm.me", "zoho.com", "zohomail.com", "gmx.com", "mail.com", "yandex.com",
]);

class WorkspaceDelegationError extends AppError {
  constructor(message = "Google Workspace has not authorized Sig Signature for this domain yet.") {
    super(message, 409, "WORKSPACE_DELEGATION_MISSING");
  }
}

class WorkspaceMailboxError extends AppError {
  constructor(message = "That mailbox could not be accessed. It may not exist or may be suspended.") {
    super(message, 404, "WORKSPACE_MAILBOX_UNAVAILABLE");
  }
}

let cachedAccount;

/** Reads the service account key from the environment. The private key never leaves this module. */
function loadServiceAccount() {
  if (cachedAccount !== undefined) return cachedAccount;
  cachedAccount = null;
  const raw = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64 || "").trim();
  if (!raw) return cachedAccount;
  try {
    const json = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    if (json.client_email && json.private_key && json.client_id) {
      cachedAccount = {
        clientEmail: String(json.client_email),
        privateKey: String(json.private_key),
        clientId: String(json.client_id),
      };
    }
  } catch (_) {
    cachedAccount = null;
  }
  return cachedAccount;
}

function resetServiceAccountCache() {
  cachedAccount = undefined;
}

function isConfigured() {
  return Boolean(loadServiceAccount());
}

/** Values the Workspace admin pastes into the Google Admin console. These are not secret. */
function getDelegationDetails() {
  const account = loadServiceAccount();
  if (!account) return null;
  return { clientId: account.clientId, scope: DELEGATION_SCOPE };
}

function validateDomainInput(input) {
  const raw = String(input || "").trim().replace(/\.$/, "");
  if (!raw) {
    return { valid: false, code: "WORKSPACE_DOMAIN_REQUIRED", message: "Enter your company domain." };
  }

  // If user entered a leading '@' like '@company.com', strip it or if internal '@' like 'ali@apple.com'
  if (raw.startsWith("@")) {
    const withoutLeadingAt = raw.slice(1).trim();
    if (!withoutLeadingAt.includes("@")) {
      // User typed '@company.com' -> validate as domain without leading @
      return validateDomainInput(withoutLeadingAt);
    }
  }

  if (raw.includes("@")) {
    return {
      valid: false,
      code: "WORKSPACE_DOMAIN_HAS_AT_SYMBOL",
      message: "Enter your domain name only, without an @ symbol (for example: company.com).",
    };
  }

  const domain = raw.toLowerCase();
  if (domain.length < 4 || domain.length > 253 || !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    return {
      valid: false,
      code: "WORKSPACE_BAD_DOMAIN",
      message: "Enter a valid company domain (for example: company.com).",
    };
  }

  if (BLOCKED_DOMAINS.has(domain)) {
    return {
      valid: false,
      code: "WORKSPACE_FREE_MAIL_DOMAIN",
      message: "Free mail providers such as gmail.com are not supported. Enter your company domain.",
    };
  }

  return { valid: true, domain };
}

function normalizeDomain(input) {
  const result = validateDomainInput(input);
  return result.valid ? result.domain : null;
}

function emailDomain(email) {
  const at = String(email || "").lastIndexOf("@");
  return at === -1 ? "" : String(email).slice(at + 1).trim().toLowerCase();
}

function newVerifyToken() {
  return crypto.randomBytes(16).toString("hex");
}

function getTxtRecord(domain, token) {
  return { host: `${TXT_HOST_PREFIX}.${domain}`, value: `${TXT_VALUE_PREFIX}${token}` };
}

/** True when the domain publishes the expected TXT value at _sigsignature.<domain>. */
async function checkDnsTxt(domain, token) {
  const { host, value } = getTxtRecord(domain, token);
  try {
    const records = await dns.resolveTxt(host);
    return records.some((chunks) => chunks.join("").trim() === value);
  } catch (error) {
    if (["ENOTFOUND", "ENODATA", "ESERVFAIL", "ETIMEOUT", "ECONNREFUSED"].includes(error.code)) return false;
    throw new BadGatewayError("Could not check your DNS record right now. Please try again.", "WORKSPACE_DNS_UNAVAILABLE");
  }
}

/** Gets a Gmail access token that acts as one mailbox in the customer's domain (domain wide delegation). */
async function getTokenForUser(email) {
  const account = loadServiceAccount();
  if (!account) {
    throw new AppError("Google Workspace is not configured on this server.", 503, "WORKSPACE_NOT_CONFIGURED");
  }
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    { iss: account.clientEmail, sub: email, scope: DELEGATION_SCOPE, aud: GOOGLE_TOKEN_URL, iat: now, exp: now + 3000 },
    account.privateKey,
    { algorithm: "RS256" }
  );

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  let json = null;
  try {
    json = await response.json();
  } catch (_) {
    json = null;
  }
  if (response.ok && json?.access_token) return json.access_token;

  const error = json?.error;
  if (error === "unauthorized_client") throw new WorkspaceDelegationError();
  if (error === "invalid_grant") throw new WorkspaceMailboxError();
  throw new BadGatewayError("Google is not responding right now. Please try again.", "WORKSPACE_UNAVAILABLE");
}

/** Proves the admin has authorized us: acts as the admin mailbox and reads its sendAs list. */
async function verifyDelegation(adminEmail) {
  try {
    const accessToken = await getTokenForUser(adminEmail);
    const response = await fetch(`${GMAIL_API_BASE}/users/me/settings/sendAs`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return response.ok;
  } catch (error) {
    if (error instanceof WorkspaceDelegationError) return false;
    if (error instanceof WorkspaceMailboxError) return false;
    throw error;
  }
}

/** Sets one mailbox's signature. The target must already be checked against the verified domain. */
async function pushForMailbox(email, html) {
  const accessToken = await getTokenForUser(email);
  try {
    await gmailService.pushSignature({ accessToken, sendAsEmail: email, html });
  } catch (error) {
    if (error instanceof gmailService.GmailReconnectRequiredError) throw new WorkspaceDelegationError();
    throw error;
  }
}

module.exports = {
  DELEGATION_SCOPE,
  WorkspaceDelegationError,
  WorkspaceMailboxError,
  isConfigured,
  resetServiceAccountCache,
  getDelegationDetails,
  validateDomainInput,
  normalizeDomain,
  emailDomain,
  newVerifyToken,
  getTxtRecord,
  checkDnsTxt,
  verifyDelegation,
  pushForMailbox,
};
