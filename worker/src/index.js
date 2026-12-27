// Svojo waitlist backend — Cloudflare Worker + D1 + Resend + Turnstile.
// Kontrakt zgodny z frontem svojo.pl (site.js):
//   POST /api/waitlist {email, consent, website(honeypot), source, turnstile,
//                       purpose, household_size, different_eating, phone, beta_consent}
//   GET  /api/count    -> {confirmed: N}
//   GET  /api/confirm?token=...  -> przekierowanie na SITE_URL/potwierdzone.html
//   GET  /api/waitlist?purpose=beta&confirmed=1  -> tylko z naglowkiem x-admin-token
//   POST /api/report-notify  -> Supabase Database Webhook (INSERT do error_reports),
//                               tylko z naglowkiem x-webhook-secret
// Sekrety wylacznie ze zmiennych srodowiskowych: RESEND_API_KEY, TURNSTILE_SECRET,
// ADMIN_TOKEN, REPORT_WEBHOOK_SECRET.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HOUSEHOLD = new Set(["1", "1-2", "2", "3", "4", "5+"]);
const DIFFERENT = new Set(["tak", "nie", "wolę nie odpowiadać", "wole nie odpowiadac"]);
const PHONE = new Set(["iphone", "android", "oba"]);

export function validateSignup(body) {
  if (!body || typeof body !== "object") return { error: "bad_body" };
  const email = String(body.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) return { error: "bad_email" };
  const purpose = body.purpose === "beta" ? "beta" : "premiere";
  const consent = body.consent === true;
  const betaConsent = body.beta_consent === true;
  if (purpose === "premiere" && !consent) return { error: "consent_required" };
  if (purpose === "beta" && !betaConsent) return { error: "beta_consent_required" };
  const pick = (v, set) => (typeof v === "string" && set.has(v) ? v : null);
  return {
    value: {
      email,
      purpose,
      consent,
      beta_consent: betaConsent,
      household_size: purpose === "beta" ? pick(body.household_size, HOUSEHOLD) : null,
      different_eating: purpose === "beta" ? pick(body.different_eating, DIFFERENT) : null,
      phone: purpose === "beta" ? pick(body.phone, PHONE) : null,
      source: typeof body.source === "string" ? body.source.slice(0, 40) : null,
    },
  };
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function corsHeaders(env, request) {
  const allowed = (env.ALLOWED_ORIGINS || "https://svojo.pl").split(",").map((s) => s.trim());
  const origin = request.headers.get("Origin") || "";
  const headers = { "Content-Type": "application/json; charset=utf-8", Vary: "Origin", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" };
  if (allowed.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type";
  }
  return headers;
}

function json(env, request, data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders(env, request) });
}

async function rateLimit(env, key, max, windowMinutes) {
  const now = new Date();
  const windowStart = new Date(now.getTime() - windowMinutes * 60000).toISOString();
  const row = await env.DB.prepare("SELECT count, window_start FROM rate_limit WHERE key = ?").bind(key).first();
  if (!row || row.window_start < windowStart) {
    await env.DB.prepare(
      "INSERT INTO rate_limit (key, count, window_start) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, window_start = excluded.window_start"
    ).bind(key, now.toISOString()).run();
    return true;
  }
  if (row.count >= max) return false;
  await env.DB.prepare("UPDATE rate_limit SET count = count + 1 WHERE key = ?").bind(key).run();
  return true;
}

async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return false; // fail-closed: brak sekretu = brak zapisu (przed wdrozeniem potwierdz sekret w panelu Cloudflare)
  if (!token) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form, signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!res) return false;
  const data = await res.json().catch(() => ({}));
  return data.success === true && (!data.hostname || data.hostname === "svojo.pl" || data.hostname === "www.svojo.pl");
}

async function sendMail(env, to, subject, html, text) {
  if (!env.RESEND_API_KEY) throw new Error("missing_resend_key");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.FROM_EMAIL || "Svojo <kontakt@svojo.pl>", to: [to], subject, html, text }),
  });
  if (!res.ok) throw new Error("resend_" + res.status);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Powiadomienia beta zawsze trafiają do Marcina: NOTIFY_EMAIL, a gdy zmienna
// jest pusta — kontakt@svojo.pl. Powiadomienia premierowe bez zmian (tylko
// gdy NOTIFY_EMAIL jest ustawione).
function betaNotifyEmail(env) {
  return env.NOTIFY_EMAIL || "kontakt@svojo.pl";
}

// Powiadomienia o zgłoszeniach z aplikacji („Zgłoś uwagę”) trafiają na
// pomoc@svojo.pl (decyzja Marcina 22.12.2026); powiadomienia beta/premiera
// zostają na kontakt@svojo.pl.
function reportNotifyEmail(env) {
  return env.REPORT_NOTIFY_EMAIL || "pomoc@svojo.pl";
}

function betaNotifyMail(signup, eventLabel, eventAt) {
  const phoneLabel = { iphone: "iPhone", android: "Android", oba: "iPhone i Android" }[signup.phone] || "nie podano";
  const differentLabel = signup.different_eating || "nie podano";
  const consentLabel = (given, at) => (given ? `tak${at ? ` (${at})` : ""}` : "nie");
  const rows = [
    ["Zdarzenie", eventLabel],
    ["Data", eventAt],
    ["E-mail zgłaszającego", signup.email],
    ["Wielkość gospodarstwa", signup.household_size || "nie podano"],
    ["Alergie / diety / inne jedzenie w rodzinie", differentLabel],
    ["Telefon", phoneLabel],
    ["Źródło", signup.source || "nie podano"],
    ["Zgoda na kontakt w sprawie bety", consentLabel(signup.beta_consent, signup.beta_consent_at)],
    ["Zgoda na powiadomienie o premierze", consentLabel(signup.consent, signup.consent_at)],
    ["Status potwierdzenia", signup.confirmed ? `potwierdzone${signup.confirmed_at ? ` (${signup.confirmed_at})` : ""}` : "niepotwierdzone"],
    ["Data zgłoszenia", signup.created_at || eventAt],
  ];
  const html = `<div style="font-family:Arial,sans-serif;color:#10202a"><p><strong>${escapeHtml(eventLabel)}</strong></p><table>${rows
    .map(([label, value]) => `<tr><td style="padding:4px 12px 4px 0"><strong>${escapeHtml(label)}</strong></td><td style="padding:4px 0">${escapeHtml(value)}</td></tr>`)
    .join("")}</table></div>`;
  const text = rows.map(([label, value]) => `${label}: ${value}`).join("\n");
  return { html, text };
}

// Błąd powiadomienia nigdy nie blokuje zapisu ani potwierdzenia.
async function sendBetaNotification(env, signup, subject, eventLabel, eventAt) {
  try {
    const mail = betaNotifyMail(signup, eventLabel, eventAt);
    await sendMail(env, betaNotifyEmail(env), subject, mail.html, mail.text);
  } catch { /* powiadomienie nie blokuje zapisu */ }
}

function confirmMail(env, purpose, link) {
  const beta = purpose === "beta";
  const subject = beta ? "Potwierdź zgłoszenie do bety Svojo" : "Potwierdź zapis na premierę Svojo";
  const intro = beta
    ? "Dziękujemy za zgłoszenie do testów wersji beta Svojo. Kliknij link, żeby potwierdzić zgłoszenie. Odezwiemy się do wybranych rodzin — miejsce w becie nie jest gwarantowane."
    : "Dziękujemy za zapis na premierę Svojo. Kliknij link, żeby potwierdzić zapis. Napiszemy w dniu premiery.";
  const html = `<div style="font-family:Arial,sans-serif;color:#10202a"><p>${intro}</p><p><a href="${link}" style="background:#01DEE8;color:#02090D;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:bold">Potwierdzam</a></p><p>Jeśli to nie Ty, zignoruj tę wiadomość. Link jest ważny 72 godziny.</p><p>Svojo · <a href="${env.SITE_URL || "https://svojo.pl"}">svojo.pl</a></p></div>`;
  const text = `${intro}\n\nPotwierdź: ${link}\n\nJeśli to nie Ty, zignoruj tę wiadomość. Link jest ważny 72 godziny.\nSvojo · svojo.pl`;
  return { subject, html, text };
}

async function handleWaitlist(request, env) {
  if (Number(request.headers.get("Content-Length") || 0) > 16384) return json(env, request, { error: "too_large" }, 413);
  let body;
  try { body = await request.json(); } catch { return json(env, request, { error: "bad_json" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json(env, request, { error: "bad_json" }, 400);
  if (body.website) return json(env, request, { ok: true }); // honeypot: cicho odrzucamy boty
  const { value, error } = validateSignup(body);
  if (error) return json(env, request, { error }, 400);

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipKey = "ip:" + (await sha256(ip));
  const emailKey = "email:" + (await sha256(value.email));
  if (!(await rateLimit(env, ipKey, 10, 60)) || !(await rateLimit(env, emailKey, 5, 60))) {
    return json(env, request, { error: "rate_limited" }, 429);
  }
  if (!(await verifyTurnstile(env, body.turnstile, ip))) {
    return json(env, request, { error: "captcha_failed" }, 400);
  }

  const now = new Date().toISOString();
  const existing = await env.DB.prepare("SELECT * FROM signups WHERE email = ?").bind(value.email).first();
  const token = randomToken();
  const tokenHash = await sha256(token);
  const ttlHours = Number(env.TOKEN_TTL_HOURS || 72);
  const expires = new Date(Date.now() + ttlHours * 3600000).toISOString();

  let signup;
  if (!existing) {
    signup = {
      email: value.email, purpose: value.purpose,
      household_size: value.household_size, different_eating: value.different_eating,
      phone: value.phone, source: value.source,
      consent: value.consent ? 1 : 0, consent_at: value.consent ? now : null,
      beta_consent: value.beta_consent ? 1 : 0, beta_consent_at: value.beta_consent ? now : null,
      confirmed: 0, confirmed_at: null, created_at: now, updated_at: now,
    };
    await env.DB.prepare(
      `INSERT INTO signups (email, purpose, household_size, different_eating, phone, source,
         consent, consent_at, beta_consent, beta_consent_at, token_hash, token_expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      value.email, value.purpose, value.household_size, value.different_eating, value.phone, value.source,
      value.consent ? 1 : 0, value.consent ? now : null,
      value.beta_consent ? 1 : 0, value.beta_consent ? now : null,
      tokenHash, expires, now, now
    ).run();
  } else {
    // Ponowny zapis: aktualizujemy cel i odpowiedzi, nie duplikujemy, nie kasujemy zgód.
    await env.DB.prepare(
      `UPDATE signups SET purpose = ?, household_size = COALESCE(?, household_size),
         different_eating = COALESCE(?, different_eating), phone = COALESCE(?, phone),
         source = COALESCE(?, source),
         consent = MAX(consent, ?), consent_at = CASE WHEN consent = 0 AND ? = 1 THEN ? ELSE consent_at END,
         beta_consent = MAX(beta_consent, ?), beta_consent_at = CASE WHEN beta_consent = 0 AND ? = 1 THEN ? ELSE beta_consent_at END,
         unsubscribed = 0, unsubscribed_at = NULL,
         token_hash = CASE WHEN confirmed = 1 THEN token_hash ELSE ? END,
         token_expires_at = CASE WHEN confirmed = 1 THEN token_expires_at ELSE ? END,
         updated_at = ?
       WHERE email = ?`
    ).bind(
      value.purpose, value.household_size, value.different_eating, value.phone, value.source,
      value.consent ? 1 : 0, value.consent ? 1 : 0, now,
      value.beta_consent ? 1 : 0, value.beta_consent ? 1 : 0, now,
      tokenHash, expires, now, value.email
    ).run();
    // Stan po aktualizacji (jak w SQL wyżej) — do treści powiadomienia beta.
    signup = {
      ...existing,
      purpose: value.purpose,
      household_size: value.household_size ?? existing.household_size,
      different_eating: value.different_eating ?? existing.different_eating,
      phone: value.phone ?? existing.phone,
      source: value.source ?? existing.source,
      consent: Math.max(existing.consent || 0, value.consent ? 1 : 0),
      consent_at: !existing.consent && value.consent ? now : existing.consent_at,
      beta_consent: Math.max(existing.beta_consent || 0, value.beta_consent ? 1 : 0),
      beta_consent_at: !existing.beta_consent && value.beta_consent ? now : existing.beta_consent_at,
      updated_at: now,
    };
    if (existing.confirmed) {
      if (value.purpose === "beta") {
        await sendBetaNotification(env, signup,
          "Potwierdzone zgłoszenie do bety Svojo (aktualizacja)",
          "Potwierdzone zgłoszenie do bety Svojo (aktualizacja)", now);
      }
      return json(env, request, { ok: true }); // bez enumeracji: nie zdradzamy, czy adres jest potwierdzony
    }
  }

  if (value.purpose === "beta") {
    const subject = existing
      ? "Aktualizacja zgłoszenia do bety Svojo (niepotwierdzone)"
      : "Nowe zgłoszenie do bety Svojo (niepotwierdzone)";
    await sendBetaNotification(env, signup, subject, subject, now);
  }

  const base = new URL(request.url).origin;
  const link = `${base}/api/confirm?token=${token}`;
  const mail = confirmMail(env, value.purpose, link);
  await sendMail(env, value.email, mail.subject, mail.html, mail.text);
  return json(env, request, { ok: true });
}

async function handleConfirm(request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") || "";
  const site = env.SITE_URL || "https://svojo.pl";
  if (!token) return Response.redirect(site + "/potwierdzone.html?status=blad", 302);
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT * FROM signups WHERE token_hash = ?").bind(hash).first();
  const now = new Date().toISOString();
  if (!row || (row.token_expires_at && row.token_expires_at < now)) {
    return Response.redirect(site + "/potwierdzone.html?status=wygasl", 302);
  }
  if (!row.confirmed) {
    await env.DB.prepare(
      "UPDATE signups SET confirmed = 1, confirmed_at = ?, token_hash = NULL, token_expires_at = NULL, updated_at = ? WHERE id = ?"
    ).bind(now, now, row.id).run();
    if (row.purpose === "beta") {
      await sendBetaNotification(env,
        { ...row, confirmed: 1, confirmed_at: now },
        "Potwierdzone zgłoszenie do bety Svojo",
        "Potwierdzone zgłoszenie do bety Svojo", now);
    } else if (env.NOTIFY_EMAIL) {
      try {
        await sendMail(env, env.NOTIFY_EMAIL, "Nowy potwierdzony zapis Svojo (premiera)",
          `<p>Potwierdzony zapis: ${escapeHtml(row.email)}</p><p>Cel: premiera</p>`,
          `Potwierdzony zapis: ${row.email}\nCel: premiera`);
      } catch { /* powiadomienie nie blokuje potwierdzenia */ }
    }
  }
  return Response.redirect(site + "/potwierdzone.html?status=ok&cel=" + row.purpose, 302);
}

// Porównanie w stałym czasie: haszujemy obie wartości (równa długość,
// długość sekretu nie wycieka), a potem porównujemy wszystkie znaki bez
// wcześniejszego wyjścia.
async function secretMatches(provided, expected) {
  const [a, b] = await Promise.all([sha256(String(provided ?? "")), sha256(String(expected ?? ""))]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const REPORT_CATEGORY_LABELS = {
  bug: "Błąd", error: "Błąd", blad: "Błąd", "błąd": "Błąd",
  idea: "Pomysł", suggestion: "Pomysł", pomysl: "Pomysł", "pomysł": "Pomysł",
  question: "Pytanie", pytanie: "Pytanie",
  other: "Coś innego", inne: "Coś innego", cos_innego: "Coś innego", "coś innego": "Coś innego",
};

function reportCategoryLabel(category) {
  const raw = typeof category === "string" ? category.trim() : "";
  if (!raw) return "nie podano";
  return REPORT_CATEGORY_LABELS[raw.toLowerCase()] || raw.slice(0, 80);
}

// Powiadomienie o zgłoszeniu z aplikacji („Zgłoś uwagę”). Wywoływane przez
// Supabase Database Webhook na INSERT do error_reports. Do maila trafiają
// wyłącznie pola wypisane niżej — celowo bez user_id i bez reszty rekordu.
async function handleReportNotify(request, env) {
  if (!env.REPORT_WEBHOOK_SECRET) {
    return json(env, request, { error: "webhook_not_configured" }, 503);
  }
  if (!(await secretMatches(request.headers.get("x-webhook-secret"), env.REPORT_WEBHOOK_SECRET))) {
    return json(env, request, { error: "unauthorized" }, 401);
  }
  if (Number(request.headers.get("Content-Length") || 0) > 16384) return json(env, request, { error: "too_large" }, 413);
  let body;
  try { body = await request.json(); } catch { return json(env, request, { error: "bad_json" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json(env, request, { error: "bad_json" }, 400);
  if (!body || body.type !== "INSERT" || body.table !== "error_reports" ||
      !body.record || typeof body.record !== "object") {
    return json(env, request, { error: "unsupported_event" }, 400);
  }
  const record = body.record;
  const field = (value, max = 200) =>
    (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : "nie podano");
  const category = reportCategoryLabel(record.category);
  const rows = [
    ["Kategoria", category],
    ["Opis", typeof record.description === "string" && record.description.trim()
      ? record.description.trim().slice(0, 5000) : "(brak opisu)"],
    ["Danie", field(record.dish_title)],
    ["Źródło", field(record.source)],
    ["Wersja aplikacji", field(record.app_version)],
    ["Platforma", field(record.platform)],
    ["Data zgłoszenia", field(record.created_at) === "nie podano" ? new Date().toISOString() : field(record.created_at)],
  ];
  const html = `<div style="font-family:Arial,sans-serif;color:#10202a"><p><strong>Nowe zgłoszenie w Svojo</strong></p><table>${rows
    .map(([label, value]) => `<tr><td style="padding:4px 12px 4px 0;vertical-align:top"><strong>${escapeHtml(label)}</strong></td><td style="padding:4px 0">${escapeHtml(value)}</td></tr>`)
    .join("")}</table></div>`;
  const text = rows.map(([label, value]) => `${label}: ${value}`).join("\n");
  const subject = `Nowe zgłoszenie w Svojo: ${category.replace(/[\r\n]+/g, " ")}`;
  // Błąd wysyłki zwraca 500 (przez główny catch), żeby Supabase mógł ponowić webhook.
  await sendMail(env, reportNotifyEmail(env), subject, html, text);
  return json(env, request, { ok: true });
}

async function handleCount(request, env) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM signups WHERE confirmed = 1 AND unsubscribed = 0"
  ).first();
  return json(env, request, { confirmed: row ? row.n : 0 });
}

async function handleAdminList(request, env) {
  const token = request.headers.get("x-admin-token") || "";
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await rateLimit(env, "admin:" + (await sha256(ip)), 20, 60))) {
    return json(env, request, { error: "rate_limited" }, 429);
  }
  if (!env.ADMIN_TOKEN || !(await secretMatches(token, env.ADMIN_TOKEN))) {
    return json(env, request, { error: "unauthorized" }, 401);
  }
  const url = new URL(request.url);
  const purpose = url.searchParams.get("purpose");
  const confirmedOnly = url.searchParams.get("confirmed") === "1";
  let sql = "SELECT email, purpose, household_size, different_eating, phone, source, consent, consent_at, beta_consent, beta_consent_at, confirmed, confirmed_at, unsubscribed, created_at, updated_at FROM signups WHERE 1=1";
  const binds = [];
  if (purpose === "beta" || purpose === "premiere") { sql += " AND purpose = ?"; binds.push(purpose); }
  if (confirmedOnly) sql += " AND confirmed = 1";
  sql += " ORDER BY created_at ASC";
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  return json(env, request, { count: results.length, signups: results });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    try {
      if (request.method === "POST" && url.pathname === "/api/waitlist") return await handleWaitlist(request, env);
      if (request.method === "POST" && url.pathname === "/api/report-notify") return await handleReportNotify(request, env);
      if (request.method === "GET" && url.pathname === "/api/count") return await handleCount(request, env);
      if (request.method === "GET" && url.pathname === "/api/confirm") return await handleConfirm(request, env);
      if (request.method === "GET" && url.pathname === "/api/waitlist") return await handleAdminList(request, env);
      if (request.method === "GET" && url.pathname === "/api/health") return json(env, request, { ok: true });
      return json(env, request, { error: "not_found" }, 404);
    } catch (err) {
      return json(env, request, { error: "server_error" }, 500);
    }
  },
};
