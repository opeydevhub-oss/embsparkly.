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

  function getUtm(name, maxLength) {
    try {
      return (new URLSearchParams(window.location.search).get(name) || "").trim().slice(0, maxLength) || null;
    } catch (error) {
      return null;
    }
  }

  function getReferrerHost() {
    try {
      return document.referrer ? new URL(document.referrer).hostname.slice(0, 253) : null;
    } catch (error) {
      return null;
    }
  }

  function sendEvent(eventName) {
    var payload = {
      event_key: makeEventKey(),
      event_name: eventName,
      page_path: window.location.pathname.slice(0, 240),
      referrer_host: getReferrerHost(),
      source: getUtm("utm_source", 100),
      medium: getUtm("utm_medium", 100),
      campaign: getUtm("utm_campaign", 120),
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
    if (target && target.closest && target.closest("#add-cart-btn, .add-cart-btn")) {
      sendEvent("add_to_cart");
    }
  }, true);

  document.addEventListener("submit", function (event) {
    if (event.target && event.target.id === "checkout-form") {
      sendEvent("checkout_start");
    }
  }, true);
})();
