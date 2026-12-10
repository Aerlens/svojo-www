(function () {
  var base = (window.SVOJO_API || "").replace(/\/$/, "");
  fetch(base + "/api/count").then(function (r) { return r.json(); }).then(function (d) {
    if (d.confirmed >= 50) document.querySelectorAll(".count").forEach(function (el) {
      el.textContent = "Już " + d.confirmed + " osób czeka na premierę.";
      el.hidden = false;
    });
  }).catch(function () {});
  document.querySelectorAll("form.wl").forEach(function (f) {
    var msg = f.querySelector(".msg"), btn = f.querySelector("button");
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      msg.className = "msg";
      var email = f.email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { msg.className = "msg err"; msg.textContent = "Wpisz poprawny adres e-mail."; return; }
      if (!f.consent.checked) { msg.className = "msg err"; msg.textContent = "Zaznacz zgodę, żebyśmy mogli napisać."; return; }
      btn.disabled = true;
      fetch(base + "/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email, consent: true, website: f.website.value, source: f.getAttribute("data-source") })
      }).then(function (r) {
        if (!r.ok) throw new Error("http " + r.status);
        f.reset();
        msg.className = "msg ok";
        msg.textContent = "Dziękujemy za rejestrację! Sprawdź spam, potwierdzenie mogło tam trafić. Napiszemy w dniu premiery.";
      }).catch(function () {
        msg.className = "msg err";
        msg.textContent = "Nie udało się zapisać. Spróbuj za chwilę albo napisz na kontakt@svojo.pl.";
      }).then(function () { btn.disabled = false; });
    });
  });
})();
