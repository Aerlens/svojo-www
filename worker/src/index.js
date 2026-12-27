// Svojo waitlist backend - Cloudflare Worker + D1 + Resend + Turnstile.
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


// Stała zasada Marcina (27.12.2026): każdy e-mail Svojo ma stopkę z logo
// i podpisem, linkiem do strony, kontaktem i social mediami. Dotyczy też
// powiadomień wewnętrznych.
function mailSite(env) {
  return (env && env.SITE_URL) || "https://svojo.pl";
}

function mailFooterText(env) {
  return [
    "",
    "Svojo. Rodzinne posiłki bez główkowania",
    "Jeden plan posiłków dla całej rodziny, z osobnymi porcjami, dietami i alergiami, wspólnym garnkiem, spiżarnią i listą zakupów.",
    `${mailSite(env)} · kontakt@svojo.pl`,
    "Instagram: https://www.instagram.com/svojo_pl/",
    "TikTok: https://www.tiktok.com/@svojo.pl",
    "YouTube: https://www.youtube.com/@svojo",
    "Facebook: https://www.facebook.com/profile.php?id=61597605923276",
  ].join("\n");
}

function mailLayout(env, { title, preheader, heading, bodyHtml }) {
  const site = mailSite(env);
  const logo = "https://svojo-api.svojo.workers.dev/img/logo-mail.png";
  const social = [
    ["Instagram", "https://www.instagram.com/svojo_pl/"],
    ["TikTok", "https://www.tiktok.com/@svojo.pl"],
    ["YouTube", "https://www.youtube.com/@svojo"],
    ["Facebook", "https://www.facebook.com/profile.php?id=61597605923276"],
  ].map(([label, href]) => `<td style="padding:0 4px 8px"><a href="${href}" style="display:inline-block;padding:8px 11px;border:1px solid #1B3038;border-radius:999px;color:#01DEE8;text-decoration:none;font-size:13px;font-weight:bold">${label}</a></td>`).join("");
  return `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>${escapeHtml(title)}</title></head><body style="margin:0;padding:0;background:#02090D"><div style="display:none;max-height:0;overflow:hidden">${escapeHtml(preheader)}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#02090D"><tr><td align="center" style="padding:28px 14px 36px"><table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background:#0B151B;border:1px solid #01DEE8;border-radius:24px;box-shadow:0 0 32px rgba(2,251,254,.28)"><tr><td align="center" style="padding:34px 28px 6px"><a href="${site}"><img src="${logo}" width="168" alt="Svojo. Rodzinne posiłki bez główkowania" style="display:block;width:168px;max-width:60%;height:auto;border:0"></a></td></tr><tr><td align="center" style="padding:14px 28px 0;font-family:Arial,Helvetica,sans-serif"><div style="font-size:27px;line-height:1.25;font-weight:bold;color:#FCEDD6">${escapeHtml(heading)}</div></td></tr>${bodyHtml}<tr><td style="padding:8px 28px 4px"><div style="height:1px;background:#1B3038"></div></td></tr><tr><td align="center" style="padding:18px 20px 2px"><a href="${site}"><img src="${logo}" width="92" alt="Svojo. Rodzinne posiłki bez główkowania" style="display:block;width:92px;height:auto;border:0;margin:0 auto"></a></td></tr><tr><td align="center" style="padding:12px 20px 2px;font-family:Arial,Helvetica,sans-serif"><table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto"><tr>${social}</tr></table></td></tr><tr><td align="center" style="padding:4px 28px 30px;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.6;color:#9FB6BC">Jeden plan posiłków dla całej rodziny, z osobnymi porcjami, dietami i alergiami, wspólnym garnkiem, spiżarnią i listą zakupów.<br><a href="${site}" style="color:#01DEE8;text-decoration:none;font-weight:bold">svojo.pl</a> · <a href="mailto:kontakt@svojo.pl" style="color:#01DEE8;text-decoration:none">kontakt@svojo.pl</a></td></tr></table></td></tr></table></body></html>`;
}

function mailRowsHtml(rows) {
  return `<tr><td style="padding:20px 24px 26px;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#02090D;border:1px solid #1B3038;border-radius:16px">${rows.map(([label, value]) => `<tr><td style="padding:10px 14px;border-bottom:1px solid #1B3038;font-size:13px;color:#9FB6BC;width:42%;vertical-align:top">${escapeHtml(label)}</td><td style="padding:10px 14px;border-bottom:1px solid #1B3038;font-size:14px;line-height:1.55;color:#F2EBDD;font-weight:bold;word-break:break-word">${escapeHtml(value)}</td></tr>`).join("")}</table></td></tr>`;
}

// Powiadomienia beta zawsze trafiają do Marcina: NOTIFY_EMAIL, a gdy zmienna
// jest pusta - kontakt@svojo.pl. Powiadomienia premierowe bez zmian (tylko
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

function betaNotifyMail(env, signup, eventLabel, eventAt) {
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
  const html = mailLayout(env, { title: eventLabel, preheader: `${eventLabel}. Svojo, rodzinne posiłki bez główkowania.`, heading: eventLabel, bodyHtml: mailRowsHtml(rows) });
  const text = rows.map(([label, value]) => `${label}: ${value}`).join("\n") + "\n" + mailFooterText(env);
  return { html, text };
}

// Błąd powiadomienia nigdy nie blokuje zapisu ani potwierdzenia.
async function sendBetaNotification(env, signup, subject, eventLabel, eventAt) {
  try {
    const mail = betaNotifyMail(env, signup, eventLabel, eventAt);
    await sendMail(env, betaNotifyEmail(env), subject, mail.html, mail.text);
  } catch { /* powiadomienie nie blokuje zapisu */ }
}

function confirmMail(env, purpose, link) {
  const beta = purpose === "beta";
  const subject = beta ? "Potwierdź zgłoszenie do bety Svojo" : "Potwierdź zapis na premierę Svojo";
  const heading = beta ? "Potwierdź zgłoszenie do testów beta" : "Potwierdź zapis na premierę";
  const intro = beta
    ? "Dziękujemy za zgłoszenie do testów wersji beta Svojo. Kliknij przycisk, żeby potwierdzić zgłoszenie. Odezwiemy się do wybranych rodzin. Miejsce w becie nie jest gwarantowane."
    : "Dziękujemy za zapis na premierę Svojo. Kliknij przycisk, żeby potwierdzić zapis. Napiszemy w dniu premiery.";
  const note = beta
    ? "Szukamy od 10 do 20 rodzin, które przetestują Svojo przed premierą."
    : "Jeden plan, porcja dla każdego. 900+ dań czeka na Twoją rodzinę.";
  const bodyHtml = `<tr><td align="center" style="padding:14px 34px 0;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.65;color:#F2EBDD">${intro}</td></tr><tr><td align="center" style="padding:26px 28px 6px;font-family:Arial,Helvetica,sans-serif"><a href="${link}" style="display:inline-block;background:#01DEE8;color:#02090D;padding:16px 44px;border-radius:999px;text-decoration:none;font-size:17px;font-weight:bold;box-shadow:0 0 22px rgba(2,251,254,.45)">Potwierdzam</a></td></tr><tr><td align="center" style="padding:14px 34px 22px;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.6;color:#9FB6BC">${note}<br>Jeśli to nie Ty, zignoruj tę wiadomość. Link jest ważny 72 godziny.</td></tr>`;
  const html = mailLayout(env, { title: subject, preheader: `${subject}. Svojo, rodzinne posiłki bez główkowania.`, heading, bodyHtml });
  const text = `${intro}

Potwierdź: ${link}

${note}
Jeśli to nie Ty, zignoruj tę wiadomość. Link jest ważny 72 godziny.\n` + mailFooterText(env);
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
    // Stan po aktualizacji (jak w SQL wyżej) - do treści powiadomienia beta.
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
        const rows = [["Zdarzenie", "Nowy potwierdzony zapis Svojo (premiera)"], ["Data", now], ["E-mail zgłaszającego", row.email], ["Cel", "premiera"], ["Status potwierdzenia", `potwierdzone (${now})`]];
        await sendMail(env, env.NOTIFY_EMAIL, "Nowy potwierdzony zapis Svojo (premiera)",
          mailLayout(env, { title: "Nowy potwierdzony zapis Svojo (premiera)", preheader: "Nowy potwierdzony zapis Svojo (premiera). Svojo, rodzinne posiłki bez główkowania.", heading: "Nowy potwierdzony zapis Svojo (premiera)", bodyHtml: mailRowsHtml(rows) }),
          rows.map(([label, value]) => `${label}: ${value}`).join("\n") + "\n" + mailFooterText(env));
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
// wyłącznie pola wypisane niżej - celowo bez user_id i bez reszty rekordu.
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
  const html = mailLayout(env, { title: `Nowe zgłoszenie w Svojo: ${category}`, preheader: "Nowe zgłoszenie w Svojo. Svojo, rodzinne posiłki bez główkowania.", heading: `Nowe zgłoszenie w Svojo: ${category}`, bodyHtml: mailRowsHtml(rows) });
  const text = rows.map(([label, value]) => `${label}: ${value}`).join("\n") + "\n" + mailFooterText(env);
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


// Oryginalne logo mailowe. Konektor GitHuba nie przyjmuje plików binarnych,
// więc Worker serwuje je pod /img/logo-mail.png do czasu wgrania PNG do repo
// jako img/logo-mail.png na svojo.pl.
const LOGO_MAIL_PNG_BASE64 =
  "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" +
  "WG4+li5f/u5Vd/35ku+/n7HNDcf99z/089pV616yLOWQjnnU4w0at/oIPL+kDctMoqhJftujjjz8lu25Tscdd1xej26dmgDprGblzFkgMnh5BQcZZAcOA2bo" +
  "RgRz587FyJGfLt+aQ+qCCy67tEP7tidIWUcOeN8zBO5sQA+pqzFYYxe16/465SWUFKBsx07E4li1fMXaH777/uyTzjjvyJde/2AytqAN5Nfk3nsfmr/fgYdd" +
  "9/wLLz8zd948RAzDgZQLd5achx6GyPRs1mPsyUDtHUCBoTNSyRp07ti209FHHf3PxnggLQi6PV6TtMpcCFxOc30mh+xzFfO2PdaOP/74wnZt2vyNYAIqDUGW" +
  "25LhESxkLvLrgdLhLIV0icKlSwQtYUQNLF22Eq++8t4bBx9y/BV33fXQ3O2wlNY//vGP6RdffPk5n332+T/Xla1dTiRgmabTQ+cqDbmN4+ROq/Au8tHF5GZe" +
  "nL/rugHSCP326LvvU889dXBo4H5F2rZtv78trb0YDGgiExJz9hy0jea0vbCfYbfp0OnDHXTbqcsuu/6BF1986fQfx036adbM2euff/aF52aPnV27vX7hF1+N" +
  "emZt2arluqH7s9Q2LwPt9saRglI2oBgFBbkn3XTTdftup1s1mjVv9pfcnHwolfbTIL866QGZ/ieAoBlRVFVWvjZt2qxftvRGhg49ufsee+xxcV5+DpRluSwO" +
  "gMaay6by6/1CHkMJARDROH6ZObPqgw8/uujo40/9dAfomXX9X/56wzvvfnDM6jVrJioG0inTJz9hYCP7IziBwuMddPrkIoaAla7DH087KTpkyJCcRnkq0eYf" +
  "S/UmK2VwrbTtqi93DPvbjS1bNmsipenwS8ICwyUE3yADGvi9SgR0yLnNaKwApatWz3rnnfeHXHHl1VcBSG7PpZw2bdrKU087/daPPhx1/vIVK9bG43GXD1Zu" +
  "QDS/oWkIplzJdwilZSE/t7DF4Ycccc7pp5/eqKdX7HQD17VrN5mfkwu2ZQAN5dAceYMON7Z9PW/fNm0QUbS2quLRHXnvw4c/uOSQPxx++O233dXlnnvu/3J7" +
  "/q5//OPhX2b/MnckSLDfzO4i67yJ30F2jOBKsUvbRWCkk3Xo0b1bqx49e/wRQHRb3+dNN900uFPHNgeCHUiz16S8OX1JXrpQCA3r16+vmDlz1ogff/yxZkvv" +
  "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" +
  "l0wku62P8tH/dFKxsoAr9iBClV1K/QGsqOwcZ72CMitmuNns8YyxUSAKyWyuwBgtJqXNCFaPWtJz33ZQ0UsmboUnj1We1xSoKum2o5p07QWVjP/JZOhPhDc3" +
  "7RwBQOWwCZm5c+eeNn5I9DjmeUdoTOsLkFKkmqSkp4Oe/bEXCP1OWcUBmqlvsqyGzYSyXIB9BOyhtjCy8TyUtYjzrkvBttTeQr1GvFcoxCeSbZ0BhT3BWJQB" +
  "lpRykUd40CCtn2fbpBhb7XL2v3f82qZ59v/Wvd9VetrVZFvpaWeQ9QuKv1SZpk/Xvsy9RKR95+X1H3wjTZ7MJ2+yTdPXXFa2pd0wAIBWzw45yfgscpvITdVM" +
  "+6ZtxHfJ3n3Vsvx2tofp3/k27/MN0pOD8/FxU7H9vUzdIrs9PtluqxlN1BLt0gFKLd3RScbvptwKcpIxKTq6P0nDx+frRverwKenzAh459wmvyp8unav2b5a" +
  "MDBeC2G8yFsXuemOz9xUfDWRckVHbTlg7G2GgyPgSYCz+/SyEe/6lebjOzifb5MV8+BJ+WWOg/H5bmNowYfcTK6N69q5nPPRjOFwHgx27mTkefBsR4iiXQ/Q" +
  "X80K88GN16j5+Px3e+k+Pt1gJ2uOYER9wfn8QOWohX6N+GzWBSJiTjIxhjE1njHWRxELcoacVKgLkpzDem39LDUfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8f" +
  "Hx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx+fzdlnn4N2hH+qho+Pj4/Pd4nTTjtz" +
  "1yeeemrpq2+9dZFfGz4+Pj4+3xlO+eUv+zSsaXrRdl1rzqefnu/XiI+Pj4/P/zT/mv7cHg8++uhJnVHcaRXLY7F03iqo2Z9+PPmEE07Y7Vta7OCUKTf/7Lln" +
  "pp/12hsvn/XwYw+fuddee5X60vTx8fHx2cCSmsTNLW1t9OyLz18AAOddeP61i5YsJiKi6c/MqD/0yCP3/pYUlZ1zzlm7P/n0E0+sXr3ixVUr6yibSVI21Upt" +
  "a5uormbZIwBMX6I+Pj4+33OOOv6ooQC0xx9/tbRQLD7V0tZKU5+YeikAXHbFZVfEEwlBRPTmu+82HnXiiXt9k47tyiuv3Pell59/Kh5fnHXcDAmRJdtKkZVv" +
  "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" ;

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
      if (request.method === "GET" && url.pathname === "/img/logo-mail.png") {
        const bytes = Uint8Array.from(atob(LOGO_MAIL_PNG_BASE64), (c) => c.charCodeAt(0));
        return new Response(bytes, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
      }
      if (request.method === "GET" && url.pathname === "/api/health") return json(env, request, { ok: true });
      return json(env, request, { error: "not_found" }, 404);
    } catch (err) {
      return json(env, request, { error: "server_error" }, 500);
    }
  },
};
