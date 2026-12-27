import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { validateSignup } from "../src/index.js";

// Minimalna atrapa D1 na potrzeby testów logiki (bez prawdziwej bazy).
function fakeDb() {
  const signups = new Map();
  const rates = new Map();
  return {
    signups,
    prepare(sql) {
      return {
        bind(...args) { this.args = args; return this; },
        async first() {
          if (sql.includes("FROM rate_limit")) return rates.get(this.args[0]) || null;
          if (sql.includes("COUNT(*)")) return { n: [...signups.values()].filter((s) => s.confirmed && !s.unsubscribed).length };
          if (sql.includes("WHERE email = ?")) return signups.get(this.args[0]) || null;
          if (sql.includes("WHERE token_hash = ?")) return [...signups.values()].find((s) => s.token_hash === this.args[0]) || null;
          return null;
        },
        async all() { return { results: [...signups.values()] }; },
        async run() {
          if (sql.includes("INSERT INTO rate_limit")) rates.set(this.args[0], { count: 1, window_start: this.args[1] });
          else if (sql.includes("UPDATE rate_limit")) rates.get(this.args[0]).count++;
          else if (sql.includes("INSERT INTO signups")) {
            const [email, purpose, household_size, different_eating, phone, source, consent, consent_at, beta_consent, beta_consent_at, token_hash, token_expires_at, created_at, updated_at] = this.args;
            signups.set(email, { id: signups.size + 1, email, purpose, household_size, different_eating, phone, source, consent, consent_at, beta_consent, beta_consent_at, confirmed: 0, unsubscribed: 0, token_hash, token_expires_at, created_at, updated_at });
          } else if (sql.includes("UPDATE signups SET purpose = ?")) {
            const [purpose, household_size, different_eating, phone, source, consent, consentFlag, consentNow, beta_consent, betaFlag, betaNow, token_hash, token_expires_at, updated_at, email] = this.args;
            const s = signups.get(email);
            if (s) {
              s.purpose = purpose;
              s.household_size = household_size ?? s.household_size;
              s.different_eating = different_eating ?? s.different_eating;
              s.phone = phone ?? s.phone;
              s.source = source ?? s.source;
              if (!s.consent && consentFlag) s.consent_at = consentNow;
              s.consent = Math.max(s.consent, consent);
              if (!s.beta_consent && betaFlag) s.beta_consent_at = betaNow;
              s.beta_consent = Math.max(s.beta_consent, beta_consent);
              s.unsubscribed = 0;
              if (!s.confirmed) { s.token_hash = token_hash; s.token_expires_at = token_expires_at; }
              s.updated_at = updated_at;
            }
          } else if (sql.includes("UPDATE signups SET confirmed = 1")) {
            const s = [...signups.values()].find((x) => x.id === this.args[2]);
            if (s) { s.confirmed = 1; s.confirmed_at = this.args[0]; s.token_hash = null; s.token_expires_at = null; }
          }
          return {};
        },
      };
    },
  };
}

const env = () => ({ DB: fakeDb(), ALLOWED_ORIGINS: "https://svojo.pl", SITE_URL: "https://svojo.pl", RESEND_API_KEY: "test", TURNSTILE_SECRET: "test-secret", FROM_EMAIL: "Svojo <kontakt@svojo.pl>" });
const post = (body, origin = "https://svojo.pl") =>
  new Request("https://api.svojo.pl/api/waitlist", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify({ turnstile: "test-token", ...body }) });

test("walidacja: beta bez zgody premierowej dozwolona, bez beta_consent odrzucana", () => {
  assert.equal(validateSignup({ email: "a@b.pl", purpose: "beta", consent: false, beta_consent: true }).value.purpose, "beta");
  assert.equal(validateSignup({ email: "a@b.pl", purpose: "beta", consent: true, beta_consent: false }).error, "beta_consent_required");
  assert.equal(validateSignup({ email: "a@b.pl", purpose: "premiere", consent: false }).error, "consent_required");
  assert.equal(validateSignup({ email: "zly", consent: true }).error, "bad_email");
});

test("zapis premiery wysyła mail i zapisuje osobny czas zgody", async () => {
  const e = env(); let sent = null;
  globalThis.fetch = async (url, opts) => { if (String(url).includes("siteverify")) return { ok: true, status: 200, json: async () => ({ success: true, hostname: "svojo.pl" }) }; sent = JSON.parse(opts.body); return { ok: true, status: 200 }; };
  const res = await worker.fetch(post({ email: "Anna@Example.pl", consent: true, purpose: "premiere", source: "hero" }), e);
  assert.equal(res.status, 200);
  const row = e.DB.signups.get("anna@example.pl");
  assert.ok(row.consent_at && !row.beta_consent_at && row.token_hash);
  assert.equal(sent.to[0], "anna@example.pl");
  assert.match(sent.html, /\/api\/confirm\?token=/);
});

test("beta bez zgody premierowej przechodzi, licznik i CORS", async () => {
  const e = env();
  globalThis.fetch = async (url) => String(url).includes("siteverify") ? { ok: true, status: 200, json: async () => ({ success: true, hostname: "svojo.pl" }) } : { ok: true, status: 200 };
  const res = await worker.fetch(post({ email: "b@example.pl", consent: false, beta_consent: true, purpose: "beta", household_size: "4", different_eating: "tak", phone: "iphone" }), e);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://svojo.pl");
  const row = e.DB.signups.get("b@example.pl");
  assert.equal(row.consent, 0); assert.ok(row.beta_consent_at);
  const evil = await worker.fetch(post({ email: "c@example.pl", consent: true }, "https://zla.example"), e);
  assert.equal(evil.headers.get("Access-Control-Allow-Origin"), null);
  const count = await worker.fetch(new Request("https://api.svojo.pl/api/count"), e);
  assert.deepEqual(await count.json(), { confirmed: 0 });
});

test("honeypot i błędne dane", async () => {
  const e = env();
  const bot = await worker.fetch(post({ email: "bot@example.pl", consent: true, website: "http://spam" }), e);
  assert.equal(bot.status, 200); assert.equal(e.DB.signups.size, 0);
  const bad = await worker.fetch(post({ email: "x", consent: true }), e);
  assert.equal(bad.status, 400);
});

test("eksport listy tylko z tokenem admina", async () => {
  const e = env(); e.ADMIN_TOKEN = "sekret-testowy";
  const no = await worker.fetch(new Request("https://api.svojo.pl/api/waitlist?purpose=beta"), e);
  assert.equal(no.status, 401);
  const yes = await worker.fetch(new Request("https://api.svojo.pl/api/waitlist?purpose=beta&confirmed=1", { headers: { "x-admin-token": "sekret-testowy" } }), e);
  assert.equal(yes.status, 200);
});

// --- Powiadomienia beta na kontakt@svojo.pl ---

function captureMails() {
  const mails = [];
  globalThis.fetch = async (url, opts) => { if (String(url).includes("siteverify")) return { ok: true, status: 200, json: async () => ({ success: true, hostname: "svojo.pl" }) }; mails.push(JSON.parse(opts.body)); return { ok: true, status: 200 }; };
  return mails;
}
const betaBody = (over = {}) => ({
  email: "rodzina@example.pl", purpose: "beta", consent: false, beta_consent: true,
  household_size: "4", different_eating: "tak", phone: "iphone", source: "beta.html", ...over,
});
const confirmUrlFrom = (mail) => mail.html.match(/https:\/\/api\.svojo\.pl\/api\/confirm\?token=[^"<\s]+/)[0];

test("zgłoszenie beta: powiadomienie niepotwierdzone na kontakt@svojo.pl (fallback bez NOTIFY_EMAIL)", async () => {
  const e = env(); // celowo bez NOTIFY_EMAIL
  const mails = captureMails();
  const res = await worker.fetch(post(betaBody()), e);
  assert.equal(res.status, 200);
  const notify = mails.find((m) => m.to[0] === "kontakt@svojo.pl");
  assert.ok(notify, "brak powiadomienia beta");
  assert.equal(notify.subject, "Nowe zgłoszenie do bety Svojo (niepotwierdzone)");
  assert.match(notify.text, /rodzina@example\.pl/);
  assert.match(notify.text, /Wielkość gospodarstwa: 4/);
  assert.match(notify.text, /Alergie \/ diety \/ inne jedzenie w rodzinie: tak/);
  assert.match(notify.text, /Telefon: iPhone/);
  assert.match(notify.text, /Źródło: beta\.html/);
  assert.match(notify.text, /Zgoda na kontakt w sprawie bety: tak \(/);
  assert.match(notify.text, /Zgoda na powiadomienie o premierze: nie/);
  assert.match(notify.text, /Status potwierdzenia: niepotwierdzone/);
  assert.ok(mails.some((m) => m.to[0] === "rodzina@example.pl"), "mail potwierdzający do zgłaszającego");
});

test("potwierdzenie bety: powiadomienie potwierdzone z danymi zgłoszenia", async () => {
  const e = env(); e.NOTIFY_EMAIL = "kontakt@svojo.pl";
  const mails = captureMails();
  await worker.fetch(post(betaBody()), e);
  const confirmMail = mails.find((m) => m.to[0] === "rodzina@example.pl");
  mails.length = 0;
  const res = await worker.fetch(new Request(confirmUrlFrom(confirmMail)), e);
  assert.equal(res.status, 302);
  assert.match(res.headers.get("Location"), /status=ok&cel=beta/);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to[0], "kontakt@svojo.pl");
  assert.equal(mails[0].subject, "Potwierdzone zgłoszenie do bety Svojo");
  assert.match(mails[0].text, /Status potwierdzenia: potwierdzone \(/);
  assert.match(mails[0].text, /Telefon: iPhone/);
});

test("ponowny zapis beta (niepotwierdzony): powiadomienie o aktualizacji, bez duplikatu", async () => {
  const e = env();
  const mails = captureMails();
  await worker.fetch(post(betaBody()), e);
  mails.length = 0;
  const res = await worker.fetch(post(betaBody({ household_size: "5+", phone: "oba" })), e);
  assert.equal(res.status, 200);
  assert.equal(e.DB.signups.size, 1);
  const notify = mails.find((m) => m.to[0] === "kontakt@svojo.pl");
  assert.equal(notify.subject, "Aktualizacja zgłoszenia do bety Svojo (niepotwierdzone)");
  assert.match(notify.text, /Wielkość gospodarstwa: 5\+/);
  assert.match(notify.text, /Telefon: iPhone i Android/);
});

test("potwierdzona premiera zmienia cel na beta: powiadomienie potwierdzone (aktualizacja)", async () => {
  const e = env(); e.NOTIFY_EMAIL = "kontakt@svojo.pl";
  const mails = captureMails();
  await worker.fetch(post({ email: "rodzina@example.pl", purpose: "premiere", consent: true, source: "hero" }), e);
  const confirmMail = mails.find((m) => m.to[0] === "rodzina@example.pl");
  await worker.fetch(new Request(confirmUrlFrom(confirmMail)), e);
  mails.length = 0;
  const res = await worker.fetch(post(betaBody()), e);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(mails.length, 1, "tylko powiadomienie, bez maila potwierdzającego");
  assert.equal(mails[0].to[0], "kontakt@svojo.pl");
  assert.equal(mails[0].subject, "Potwierdzone zgłoszenie do bety Svojo (aktualizacja)");
  assert.match(mails[0].text, /Status potwierdzenia: potwierdzone/);
});

test("błąd wysyłki powiadomienia beta nie blokuje zapisu ani potwierdzenia", async () => {
  const e = env();
  const mails = [];
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("siteverify")) return { ok: true, status: 200, json: async () => ({ success: true, hostname: "svojo.pl" }) };
    const mail = JSON.parse(opts.body); mails.push(mail);
    return mail.to[0] === "kontakt@svojo.pl" ? { ok: false, status: 500 } : { ok: true, status: 200 };
  };
  const res = await worker.fetch(post(betaBody()), e);
  assert.equal(res.status, 200);
  const confirmMail = mails.find((m) => m.to[0] === "rodzina@example.pl");
  const conf = await worker.fetch(new Request(confirmUrlFrom(confirmMail)), e);
  assert.equal(conf.status, 302);
  assert.match(conf.headers.get("Location"), /status=ok&cel=beta/);
});

test("powiadomienie beta escapuje HTML z pól formularza", async () => {
  const e = env();
  const mails = captureMails();
  await worker.fetch(post(betaBody({ source: "<script>alert(1)</script>" })), e);
  const notify = mails.find((m) => m.to[0] === "kontakt@svojo.pl");
  assert.ok(!notify.html.includes("<script>alert(1)</script>"));
  assert.match(notify.html, /&lt;script&gt;/);
});

test("premiera bez zmian: brak powiadomienia przy zapisie, powiadomienie po potwierdzeniu", async () => {
  const e = env(); e.NOTIFY_EMAIL = "kontakt@svojo.pl";
  const mails = captureMails();
  await worker.fetch(post({ email: "anna@example.pl", purpose: "premiere", consent: true, source: "hero" }), e);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to[0], "anna@example.pl");
  const confirmMail = mails[0];
  mails.length = 0;
  await worker.fetch(new Request(confirmUrlFrom(confirmMail)), e);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, "Nowy potwierdzony zapis Svojo (premiera)");
});

// --- Powiadomienia zgłoszeń z aplikacji (POST /api/report-notify) ---

const reportBody = (recordOver = {}) => ({
  type: "INSERT",
  table: "error_reports",
  record: {
    category: "bug",
    description: "Karuzela dań nie przesuwa kropek.",
    dish_title: "Pierogi ruskie",
    app_version: "0.56b",
    platform: "android",
    source: "profil",
    created_at: "2026-12-22T13:30:00.000Z",
    user_id: "user-id-ktore-nie-moze-trafic-do-maila",
    ...recordOver,
  },
});
const reportPost = (body, secret) =>
  new Request("https://api.svojo.pl/api/report-notify", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(secret === undefined ? {} : { "x-webhook-secret": secret }),
    },
    body: JSON.stringify(body),
  });

test("report-notify: poprawny webhook wysyła mail na pomoc@svojo.pl (fallback bez REPORT_NOTIFY_EMAIL), bez user_id", async () => {
  const e = env(); // celowo bez REPORT_NOTIFY_EMAIL; NOTIFY_EMAIL nie steruje zgłoszeniami
  e.NOTIFY_EMAIL = "kontakt@svojo.pl";
  e.REPORT_WEBHOOK_SECRET = "sekret-webhooka-test";
  const mails = captureMails();
  const res = await worker.fetch(reportPost(reportBody(), "sekret-webhooka-test"), e);
  assert.equal(res.status, 200);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to[0], "pomoc@svojo.pl");
  assert.equal(mails[0].subject, "Nowe zgłoszenie w Svojo: Błąd");
  assert.match(mails[0].text, /Kategoria: Błąd/);
  assert.match(mails[0].text, /Opis: Karuzela dań nie przesuwa kropek\./);
  assert.match(mails[0].text, /Danie: Pierogi ruskie/);
  assert.match(mails[0].text, /Źródło: profil/);
  assert.match(mails[0].text, /Wersja aplikacji: 0\.56b/);
  assert.match(mails[0].text, /Platforma: android/);
  assert.match(mails[0].text, /Data zgłoszenia: 2026-12-22T13:30:00\.000Z/);
  assert.ok(!mails[0].text.includes("user_id") && !mails[0].html.includes("user_id"));
  assert.ok(!mails[0].text.includes("user-id-ktore-nie-moze-trafic-do-maila"));
  assert.ok(!mails[0].html.includes("user-id-ktore-nie-moze-trafic-do-maila"));
});

test("report-notify: zły albo brakujący sekret zwraca 401 i nie wysyła maila", async () => {
  const e = env();
  e.REPORT_WEBHOOK_SECRET = "sekret-webhooka-test";
  const mails = captureMails();
  const wrong = await worker.fetch(reportPost(reportBody(), "zly-sekret"), e);
  assert.equal(wrong.status, 401);
  const missing = await worker.fetch(reportPost(reportBody()), e);
  assert.equal(missing.status, 401);
  assert.equal(mails.length, 0);
});

test("report-notify: brak REPORT_WEBHOOK_SECRET w env zwraca 503 i nie wysyła maila", async () => {
  const e = env(); // celowo bez REPORT_WEBHOOK_SECRET
  const mails = captureMails();
  const res = await worker.fetch(reportPost(reportBody(), "cokolwiek"), e);
  assert.equal(res.status, 503);
  assert.equal(mails.length, 0);
});

test("report-notify: escapuje HTML z opisu i nazwy dania", async () => {
  const e = env();
  e.REPORT_WEBHOOK_SECRET = "sekret-webhooka-test";
  const mails = captureMails();
  const res = await worker.fetch(
    reportPost(reportBody({
      category: "idea",
      description: '<script>alert("x")</script> & koniec',
      dish_title: "<b>Pierogi</b>",
    }), "sekret-webhooka-test"),
    e
  );
  assert.equal(res.status, 200);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, "Nowe zgłoszenie w Svojo: Pomysł");
  assert.ok(!mails[0].html.includes('<script>alert("x")</script>'));
  assert.ok(!mails[0].html.includes("<b>Pierogi</b>"));
  assert.match(mails[0].html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; koniec/);
  assert.match(mails[0].html, /&lt;b&gt;Pierogi&lt;\/b&gt;/);
});

test("beta: gospodarstwo jednoosobowe zapisuje household_size=1", async () => {
  const e = env();
  const mails = captureMails();
  const res = await worker.fetch(post(betaBody({ household_size: "1" })), e);
  assert.equal(res.status, 200);
  assert.equal(e.DB.signups.get("rodzina@example.pl").household_size, "1");
  const notify = mails.find((m) => m.to[0] === "kontakt@svojo.pl");
  assert.match(notify.text, /Wielkość gospodarstwa: 1/);
  assert.equal(validateSignup({ email: "a@b.pl", purpose: "beta", beta_consent: true, household_size: "1" }).value.household_size, "1");
});

test("każdy mail ma logo i stopkę Svojo z social mediami, bez pauz", async () => {
  const e = env();
  e.REPORT_WEBHOOK_SECRET = "sekret-webhooka-test";
  const mails = captureMails();
  await worker.fetch(post({ email: "anna@example.pl", purpose: "premiere", consent: true, source: "hero" }), e);
  await worker.fetch(post(betaBody()), e);
  await worker.fetch(reportPost(reportBody(), "sekret-webhooka-test"), e);
  assert.ok(mails.length >= 4, "premiera, beta, powiadomienie beta i zgłoszenie");
  for (const mail of mails) {
    assert.match(mail.html, /https:\/\/svojo-api\.svojo\.workers\.dev\/img\/logo-mail\.png/);
    assert.match(mail.html, /Rodzinne posiłki bez główkowania/);
    assert.match(mail.html, /instagram\.com\/svojo_pl/);
    assert.match(mail.html, /tiktok\.com\/@svojo\.pl/);
    assert.match(mail.html, /youtube\.com\/@svojo/);
    assert.match(mail.html, /facebook\.com\/profile\.php\?id=61597605923276/);
    assert.match(mail.html, /kontakt@svojo\.pl/);
    assert.match(mail.text, /Svojo\. Rodzinne posiłki bez główkowania/);
    assert.match(mail.text, /https:\/\/svojo\.pl · kontakt@svojo\.pl/);
    assert.ok(!mail.html.includes("—") && !mail.html.includes("–"), "bez pauz w HTML");
    assert.ok(!mail.text.includes("—") && !mail.text.includes("–"), "bez pauz w tekście");
  }
});
