(function () {
  var base = (window.SVOJO_API || "").replace(/\/$/, "");
  fetch(base + "/api/count").then(function (r) { return r.json(); }).then(function (d) {
    if (d.confirmed >= 50) document.querySelectorAll(".count").forEach(function (el) {
      el.textContent = "Już " + d.confirmed + " osób czeka na premierę.";
      el.hidden = false;
    });
  }).catch(function () {});
  // Cloudflare Turnstile: ładowany tylko gdy w config.js jest SVOJO_TURNSTILE_SITEKEY.
  var siteKey = window.SVOJO_TURNSTILE_SITEKEY || "";
  var tsReady = null;
  function loadTurnstile() {
    if (tsReady) return tsReady;
    tsReady = new Promise(function (resolve, reject) {
      if (window.turnstile) return resolve(window.turnstile);
      var sc = document.createElement("script");
      sc.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      sc.async = true;
      sc.onload = function () { resolve(window.turnstile); };
      sc.onerror = function () { reject(new Error("turnstile")); };
      document.head.appendChild(sc);
    });
    return tsReady;
  }
  document.querySelectorAll("form.wl").forEach(function (f) {
    var msg = f.querySelector(".msg"), btn = f.querySelector("button");
    var token = "", widgetId = null;
    if (siteKey) {
      var box = document.createElement("div");
      box.className = "cf-ts";
      var after = f.querySelector(".consent") || btn;
      after.parentNode.insertBefore(box, after.nextSibling);
      loadTurnstile().then(function (ts) {
        widgetId = ts.render(box, {
          sitekey: siteKey, theme: "dark", language: "pl", appearance: "interaction-only",
          callback: function (t) { token = t; },
          "expired-callback": function () { token = ""; },
          "error-callback": function () { token = ""; }
        });
      }).catch(function () { /* brak skryptu Cloudflare (np. blokada reklam): formularz próbuje bez tokenu */ });
    }
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      msg.className = "msg";
      var email = f.email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { msg.className = "msg err"; msg.textContent = "Wpisz poprawny adres e-mail."; return; }
      if (!f.consent.checked) { msg.className = "msg err"; msg.textContent = "Zaznacz zgodę, żebyśmy mogli napisać."; return; }
      if (siteKey && widgetId !== null && !token) { msg.className = "msg err"; msg.textContent = "Chwileczkę, sprawdzamy zabezpieczenie. Spróbuj za moment."; return; }
      btn.disabled = true;
      fetch(base + "/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email, consent: true, website: f.website.value, source: f.getAttribute("data-source"), turnstile: token })
      }).then(function (r) {
        if (r.status === 400) return r.json().then(function (d) { throw new Error(d && /^captcha_/.test(d.error || "") ? "captcha" : "http 400"); }, function () { throw new Error("http 400"); });
        if (!r.ok) throw new Error("http " + r.status);
        f.reset();
        msg.className = "msg ok";
        msg.textContent = "Dziękujemy za rejestrację! Sprawdź spam, potwierdzenie mogło tam trafić. Napiszemy w dniu premiery.";
      }).catch(function (err) {
        msg.className = "msg err";
        msg.textContent = err && err.message === "captcha"
          ? "Nie udało się sprawdzić zabezpieczenia. Odśwież stronę i spróbuj jeszcze raz albo napisz na kontakt@svojo.pl."
          : "Nie udało się zapisać. Spróbuj za chwilę albo napisz na kontakt@svojo.pl.";
      }).then(function () {
        btn.disabled = false;
        // token Turnstile jest jednorazowy: po każdej próbie prosimy o nowy
        token = "";
        if (widgetId !== null && window.turnstile) { try { window.turnstile.reset(widgetId); } catch (e) { /* bez znaczenia */ } }
      });
    });
  });
})();
