const env = require("../config/env");

const KLAVIYO_API_URL = "https://a.klaviyo.com/api";
const KLAVIYO_REVISION = "2024-10-15";

/**
 * Helper to execute authorized Klaviyo REST API v3 requests.
 * Uses the private server-side API key.
 *
 * @param {string} endpoint - API path relative to https://a.klaviyo.com/api
 * @param {object} options - fetch options (method, body, etc.)
 * @returns {Promise<any>}
 */
async function klaviyoFetch(endpoint, options = {}) {
  const apiKey = env.KLAVIYO_API_KEY;
  if (!apiKey) {
    return null;
  }

  const url = `${KLAVIYO_API_URL}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;
  const headers = {
    Authorization: `Klaviyo-API-Key ${apiKey}`,
    revision: KLAVIYO_REVISION,
    "Content-Type": "application/json",
    Accept: "application/json",
    ...options.headers,
  };

  try {
    const res = await fetch(url, {
      ...options,
      headers,
    });

    if (res.status === 202 || res.status === 204) {
      return { success: true, status: res.status };
    }

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }

    if (!res.ok) {
      console.warn(`[Klaviyo API] ${options.method || "GET"} ${endpoint} returned ${res.status}:`, data);
      return { error: data, status: res.status };
    }

    return { data, status: res.status };
  } catch (err) {
    console.error(`[Klaviyo API] Network error calling ${endpoint}:`, err.message);
    return null;
  }
}

const klaviyoService = {
  /**
   * Dispatches a custom event to Klaviyo Events API.
   * Event names are case-sensitive.
   *
   * @param {object} params
   * @param {string} params.eventName - e.g. "Account Created", "Signature Created", "Signature Updated", "User Active"
   * @param {string} params.email - User email identifier
   * @param {object} [params.properties] - Event properties
   * @param {string} [params.uniqueId] - Deduplication ID (e.g. "signature_created_<signatureId>")
   * @param {string} [params.firstName] - Optional first name to attach to profile
   * @returns {Promise<any>}
   */
  async trackEvent({ eventName, email, properties = {}, uniqueId, firstName }) {
    if (!email) return null;

    const attributes = {
      properties,
      metric: {
        data: {
          type: "metric",
          attributes: {
            name: eventName,
          },
        },
      },
      profile: {
        data: {
          type: "profile",
          attributes: {
            email: email.trim().toLowerCase(),
            ...(firstName ? { first_name: firstName } : {}),
          },
        },
      },
    };

    if (uniqueId) {
      attributes.unique_id = String(uniqueId);
    }

    return klaviyoFetch("/events", {
      method: "POST",
      body: JSON.stringify({
        data: {
          type: "event",
          attributes,
        },
      }),
    });
  },

  /**
   * Tracks "Account Created" when a user signs up.
   *
   * @param {object} params
   * @param {string} params.userId
   * @param {string} params.email
   * @param {string} params.firstName
   * @param {Date|string} [params.signupDate]
   */
  async trackAccountCreated({ userId, email, firstName, signupDate }) {
    const signupDateIso = signupDate
      ? new Date(signupDate).toISOString()
      : new Date().toISOString();

    return this.trackEvent({
      eventName: "Account Created",
      email,
      firstName,
      uniqueId: `account_created_${userId || email}`,
      properties: {
        first_name: firstName || "",
        signup_date: signupDateIso,
      },
    });
  },

  /**
   * Tracks "Signature Created" when a user saves a signature.
   *
   * @param {object} params
   * @param {string} params.email
   * @param {string} params.signatureId
   * @param {string} [params.templateName]
   * @param {string} [params.firstName]
   */
  async trackSignatureCreated({ email, signatureId, templateName, firstName }) {
    return this.trackEvent({
      eventName: "Signature Created",
      email,
      firstName,
      uniqueId: `signature_created_${signatureId}`,
      properties: {
        signature_id: signatureId,
        template_name: templateName || "Standard",
      },
    });
  },

  /**
   * Tracks "Signature Updated" when a user edits an existing saved signature.
   *
   * @param {object} params
   * @param {string} params.email
   * @param {string} params.signatureId
   * @param {string} [params.firstName]
   */
  async trackSignatureUpdated({ email, signatureId, firstName }) {
    return this.trackEvent({
      eventName: "Signature Updated",
      email,
      firstName,
      uniqueId: `signature_updated_${signatureId}_${Date.now()}`,
      properties: {
        signature_id: signatureId,
      },
    });
  },

  /**
   * Tracks "User Active" when a user logs in or uses the product.
   * Rate limited to at most once per 24 hours.
   *
   * @param {object} params
   * @param {string} params.email
   * @param {string} [params.firstName]
   */
  async trackUserActive({ email, firstName }) {
    const today = new Date().toISOString().slice(0, 10);
    return this.trackEvent({
      eventName: "User Active",
      email,
      firstName,
      uniqueId: `user_active_${email}_${today}`,
      properties: {},
    });
  },

  /**
   * Subscribes a user to Klaviyo newsletter/marketing list (e.g. list R9WyB4) with email consent.
   * Uses Klaviyo Bulk Profile Subscription Jobs API.
   *
   * @param {object} params
   * @param {string} params.email
   * @param {string} [params.firstName]
   * @param {string} [params.listId] - Defaults to env.KLAVIYO_LIST_ID or R9WyB4
   */
  async subscribeProfile({ email, firstName, listId = env.KLAVIYO_LIST_ID }) {
    if (!email) return null;

    const payload = {
      data: {
        type: "profile-subscription-bulk-create-job",
        attributes: {
          custom_source: "Marketing Signup Consent",
          profiles: {
            data: [
              {
                type: "profile",
                attributes: {
                  email: email.trim().toLowerCase(),
                  subscriptions: {
                    email: {
                      marketing: {
                        consent: "SUBSCRIBED",
                      },
                    },
                  },
                },
              },
            ],
          },
        },
        relationships: {
          list: {
            data: {
              type: "list",
              id: listId,
            },
          },
        },
      },
    };

    return klaviyoFetch("/profile-subscription-bulk-create-jobs", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /**
   * Sets custom profile property (e.g. feedback_rating: 1-5).
   * Uses Klaviyo Bulk Import Jobs API to safely upsert existing and new profiles.
   *
   * @param {object} params
   * @param {string} params.email
   * @param {number} params.rating - 1 to 5
   */
  async setFeedbackRating({ email, rating }) {
    if (!email || typeof rating !== "number") return null;

    const payload = {
      data: {
        type: "profile-bulk-import-job",
        attributes: {
          profiles: {
            data: [
              {
                type: "profile",
                attributes: {
                  email: email.trim().toLowerCase(),
                  properties: {
                    feedback_rating: Number(rating),
                  },
                },
              },
            ],
          },
        },
      },
    };

    return klaviyoFetch("/profile-bulk-import-jobs", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
};

module.exports = klaviyoService;
