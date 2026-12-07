(function () {
  "use strict";

  var endpoint = "https://br-aged-recipe-bhlh0dw4-growthapi.compute.c-10.eu-central-1.aws.neon.tech/api/storefront/events";
  var host = window.location.hostname.toLowerCase();
  if (window.location.protocol !== "https:" || (host !== "embsparkly.com" && host !== "www.embsparkly.com")) return;

  function makeEventKey() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (char) {
      var random = Math.random() * 16 | 0;
      return (char === "x" ? random : (random & 3 | 8)).toString(16);
    });
  }

  // Preserve campaign attribution while shoppers move between store pages.
  // This stores only campaign tags, never customer details, and expires after 30 days.
  var ATTRIBUTION_KEY = "emb_sparkly_growth_attribution_v1";
  var ATTRIBUTION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

  function readStoredAttribution() {
    try {
      var stored = JSON.parse(window.localStorage.getItem(ATTRIBUTION_KEY) || "null");
      if (!stored || !stored.savedAt || Date.now() - stored.savedAt > ATTRIBUTION_TTL_MS) return null;
      return {
        source: typeof stored.source === "string" ? stored.source.slice(0, 100) : null,
        medium: typeof stored.medium === "string" ? stored.medium.slice(0, 100) : null,
        campaign: typeof stored.campaign === "string" ? stored.campaign.slice(0, 120) : null
      };
    } catch (error) {
      return null;
    }
  }

  function getTrackingAttribution() {
    var params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch (error) {
      return readStoredAttribution() || { source: null, medium: null, campaign: null };
    }

    var source = (params.get("utm_source") || "").trim().slice(0, 100);
    var medium = (params.get("utm_medium") || "").trim().slice(0, 100);
    var campaign = (params.get("utm_campaign") || "").trim().slice(0, 120);
    var hasIncomingTags = Boolean(source || medium || campaign);

    if (hasIncomingTags) {
      var next = {
        source: source || null,
        medium: medium || null,
        campaign: campaign || null,
        savedAt: Date.now()
      };
      try {
        window.localStorage.setItem(ATTRIBUTION_KEY, JSON.stringify(next));
      } catch (error) {
        // The current page can still be measured even when storage is blocked.
      }
      return { source: next.source, medium: next.medium, campaign: next.campaign };
    }

    return readStoredAttribution() || { source: null, medium: null, campaign: null };
  }

  function getReferrerHost() {
    try {
      return document.referrer ? new URL(document.referrer).hostname.slice(0, 253) : null;
    } catch (error) {
      return null;
    }
  }

  function sendEvent(eventName) {
    var attribution = getTrackingAttribution();
    var payload = {
      event_key: makeEventKey(),
      event_name: eventName,
      page_path: window.location.pathname.slice(0, 240),
      referrer_host: getReferrerHost(),
      source: attribution.source,
      medium: attribution.medium,
      campaign: attribution.campaign,
      device_category: window.innerWidth <= 767 ? "mobile" : (window.innerWidth <= 1024 ? "tablet" : "desktop")
    };

    try {
      fetch(endpoint, {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true
      }).catch(function () {
        // Analytics must never interrupt shopping or checkout.
      });
    } catch (error) {
      // Analytics must never interrupt shopping or checkout.
    }
  }

  sendEvent("page_view");
  if (/\/product\.html$/i.test(window.location.pathname)) sendEvent("product_view");

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || !target.closest) return;

    if (target.closest("#add-cart-btn, .add-cart-btn")) {
      sendEvent("add_to_cart");
      return;
    }

    // This records only a click on a public WhatsApp contact link. It does not
    // read message contents or claim that a conversation was started.
    var whatsappLink = target.closest('a[href*="wa.me/"], a[href*="api.whatsapp.com/"]');
    if (whatsappLink) sendEvent("whatsapp_click");
  }, true);

  document.addEventListener("submit", function (event) {
    if (event.target && event.target.id === "checkout-form") {
      sendEvent("checkout_start");
    }
  }, true);
})();
