/**
 * Moneta To-Do — Cloudflare Worker API.
 *
 * Serves the static front-end from env.ASSETS and a small JSON API backed by
 * D1 (env.DB). Every list and item query is scoped to a signed-in user who
 * owns the list or has been given access through a share.
 */

const SESSION_COOKIE = "session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const RESET_TTL_SECONDS = 30 * 60; // 30 minutes
const PBKDF2_ITERATIONS = 100000;
const MAX_BODY_BYTES = 16 * 1024;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      ...extraHeaders,
    },
  });
}

function fail(status, message) {
  return json({ error: message }, status);
}

async function readJson(request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_BODY_BYTES) return null;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return null;
    if (!text) return null;
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return data;
  } catch {
    return null;
  }
}

function base64url(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// Passwords (PBKDF2-SHA256 with a random salt per user)
// ---------------------------------------------------------------------------

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    key,
    256
  );
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(new Uint8Array(bits))}`;
}

async function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 100000) return false;
    const salt = base64ToBytes(parts[2]);
    const expected = parts[3];
    const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      key,
      256
    );
    return timingSafeEqual(bytesToBase64(new Uint8Array(bits)), expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Schema (created/upgraded on first request, cached per isolate)
// ---------------------------------------------------------------------------

let schemaReady = null;

async function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await env.DB.batch([
        env.DB.prepare(
          `CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            created_at INTEGER NOT NULL
          )`
        ),
        env.DB.prepare(
          `CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
          )`
        ),
        env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`),
        env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`),
        env.DB.prepare(
          `CREATE TABLE IF NOT EXISTS lists (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`
        ),
        env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_lists_user ON lists(user_id)`),
        env.DB.prepare(
          `CREATE TABLE IF NOT EXISTS items (
            id TEXT PRIMARY KEY,
            list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
            text TEXT NOT NULL,
            done INTEGER NOT NULL DEFAULT 0,
            due_date TEXT,
            position INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`
        ),
        env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_items_list ON items(list_id)`),
        env.DB.prepare(
          `CREATE TABLE IF NOT EXISTS list_shares (
            list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (list_id, user_id)
          )`
        ),
        env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_list_shares_user ON list_shares(user_id)`),
        env.DB.prepare(
          `CREATE TABLE IF NOT EXISTS password_resets (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL,
            used_at INTEGER,
            created_at INTEGER NOT NULL
          )`
        ),
        env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id)`),
      ]);

      // Upgrade databases created before due dates and manual ordering existed.
      const info = await env.DB.prepare("PRAGMA table_info(items)").all();
      const columns = new Set((info.results || []).map((c) => c.name));
      if (!columns.has("due_date")) {
        await env.DB.prepare("ALTER TABLE items ADD COLUMN due_date TEXT").run();
      }
      if (!columns.has("position")) {
        await env.DB.prepare("ALTER TABLE items ADD COLUMN position INTEGER NOT NULL DEFAULT 0").run();
      }
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

// ---------------------------------------------------------------------------
// Sessions and cookies
// ---------------------------------------------------------------------------

function parseCookies(request) {
  const header = request.headers.get("cookie") || "";
  const cookies = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) cookies[name] = value;
  }
  return cookies;
}

function sessionCookie(token, url, maxAge) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

async function createSession(env, userId) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_SECONDS * 1000;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(
      tokenHash,
      userId,
      expiresAt,
      now
    ),
  ]);
  return token;
}

async function getSessionUser(request, env) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token || token.length > 200) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT s.token_hash, s.expires_at, u.id, u.email
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first();
  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  return { id: row.id, email: row.email };
}

// ---------------------------------------------------------------------------
// Simple in-memory rate limit for auth attempts (best effort per isolate)
// ---------------------------------------------------------------------------

const rateBuckets = new Map();
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60 * 1000;

function rateLimited(request, key) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const bucketKey = `${key}:${ip}`;
  const now = Date.now();
  const bucket = rateBuckets.get(bucketKey);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) if (v.resetAt <= now) rateBuckets.delete(k);
    }
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateListName(value) {
  if (typeof value !== "string") return { error: "Enter a list name." };
  const name = value.trim().replace(/\s+/g, " ");
  if (!name) return { error: "Enter a list name." };
  if (name.length > 100) return { error: "List names can be at most 100 characters." };
  return { name };
}

function validateItemText(value) {
  if (typeof value !== "string") return { error: "Enter the item text." };
  const text = value.trim();
  if (!text) return { error: "Enter the item text." };
  if (text.length > 500) return { error: "Items can be at most 500 characters." };
  return { text };
}

function validateDueDate(value) {
  if (value === null || value === undefined || value === "") return { dueDate: null };
  if (typeof value !== "string") return { error: "Enter a valid due date." };
  const date = value.trim();
  if (!date) return { dueDate: null };
  if (!DATE_RE.test(date)) return { error: "Enter a valid due date." };
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    return { error: "Enter a valid due date." };
  }
  const year = parsed.getUTCFullYear();
  if (year < 1970 || year > 2200) return { error: "Enter a valid due date." };
  return { dueDate: date };
}

function validatePassword(password) {
  if (typeof password !== "string" || !password) return { error: "Enter a password." };
  if (password.length < 8) return { error: "Use at least 8 characters for your password." };
  if (password.length > 200) return { error: "Password is too long." };
  return { password };
}

// ---------------------------------------------------------------------------
// Auth handlers
// ---------------------------------------------------------------------------

async function handleSignup(request, env, url) {
  if (rateLimited(request, "signup")) return fail(429, "Too many attempts. Wait a minute and try again.");
  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");

  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";

  if (!email) return fail(400, "Enter your email address.");
  if (email.length > 254 || !EMAIL_RE.test(email)) return fail(400, "Enter a valid email address.");
  if (!password) return fail(400, "Enter a password.");
  if (password.length < 8) return fail(400, "Use at least 8 characters for your password.");
  if (password.length > 200) return fail(400, "Password is too long.");

  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) return fail(409, "An account with this email already exists. Sign in instead.");

  const id = crypto.randomUUID();
  const now = Date.now();
  const passwordHash = await hashPassword(password);
  try {
    await env.DB.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)")
      .bind(id, email, passwordHash, now)
      .run();
  } catch (err) {
    if (String(err && err.message).includes("UNIQUE")) {
      return fail(409, "An account with this email already exists. Sign in instead.");
    }
    throw err;
  }

  const token = await createSession(env, id);
  return json(
    { user: { id, email } },
    201,
    { "set-cookie": sessionCookie(token, url, SESSION_TTL_SECONDS) }
  );
}

async function handleLogin(request, env, url) {
  if (rateLimited(request, "login")) return fail(429, "Too many attempts. Wait a minute and try again.");
  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");

  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";

  if (!email) return fail(400, "Enter your email address.");
  if (!password) return fail(400, "Enter your password.");

  const user = await env.DB.prepare("SELECT id, email, password_hash FROM users WHERE email = ?").bind(email).first();
  if (!user) return fail(401, "Wrong email or password.");

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) return fail(401, "Wrong email or password.");

  const token = await createSession(env, user.id);
  return json(
    { user: { id: user.id, email: user.email } },
    200,
    { "set-cookie": sessionCookie(token, url, SESSION_TTL_SECONDS) }
  );
}

async function handleLogout(request, env, url) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (token && token.length <= 200) {
    const tokenHash = await sha256Hex(token);
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
  }
  return json({ ok: true }, 200, { "set-cookie": sessionCookie("", url, 0) });
}

// ---------------------------------------------------------------------------
// Password reset (email through Resend when configured)
// ---------------------------------------------------------------------------

async function sendResetEmail(env, to, resetUrl) {
  if (!env.RESEND_API_KEY) return { sent: false };
  const from = env.EMAIL_FROM || "Moneta To-Do <onboarding@resend.dev>";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: "Reset your Moneta To-Do password",
        text:
          `Use this link to choose a new password. It works once and expires in 30 minutes:\n\n${resetUrl}\n\n` +
          "If you did not ask for this, you can ignore this email.",
        html:
          "<p>Use this link to choose a new password. It works once and expires in 30 minutes:</p>" +
          `<p><a href="${resetUrl}">${resetUrl}</a></p>` +
          "<p>If you did not ask for this, you can ignore this email.</p>",
      }),
    });
    if (!res.ok) {
      console.error("Reset email failed:", res.status, await res.text());
      return { sent: false };
    }
    return { sent: true };
  } catch (err) {
    console.error("Reset email error:", err);
    return { sent: false };
  }
}

async function handleForgotPassword(request, env, url) {
  if (rateLimited(request, "forgot")) return fail(429, "Too many attempts. Wait a minute and try again.");
  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");

  const email = normalizeEmail(body.email);
  if (!email) return fail(400, "Enter your email address.");
  if (email.length > 254 || !EMAIL_RE.test(email)) return fail(400, "Enter a valid email address.");

  const generic = {
    ok: true,
    message: "If an account exists for that email, we sent a reset link. Check your inbox and spam folder.",
  };

  const user = await env.DB.prepare("SELECT id, email FROM users WHERE email = ?").bind(email).first();
  if (!user) return json(generic);

  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const expiresAt = now + RESET_TTL_SECONDS * 1000;

  await env.DB.batch([
    env.DB.prepare("DELETE FROM password_resets WHERE user_id = ? AND (used_at IS NOT NULL OR expires_at <= ?)").bind(
      user.id,
      now
    ),
    env.DB.prepare(
      "INSERT INTO password_resets (token_hash, user_id, expires_at, used_at, created_at) VALUES (?, ?, ?, NULL, ?)"
    ).bind(tokenHash, user.id, expiresAt, now),
  ]);

  const resetUrl = `${url.origin}/reset?token=${encodeURIComponent(token)}`;
  const mail = await sendResetEmail(env, user.email, resetUrl);
  if (mail.sent) return json(generic);

  // No email provider is configured. Return the one-time link so the flow can
  // still be used and tested. Set SHOW_RESET_LINK=0 to hide it when email works.
  if (env.SHOW_RESET_LINK === "0") return json(generic);
  return json({
    ...generic,
    emailSent: false,
    resetUrl,
    note: "Email delivery is not set up yet, so here is your one-time reset link instead. It expires in 30 minutes.",
  });
}

async function handleResetPassword(request, env, url) {
  if (rateLimited(request, "reset")) return fail(429, "Too many attempts. Wait a minute and try again.");
  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");

  const token = typeof body.token === "string" ? body.token.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!token || token.length > 200) return fail(400, "This reset link is invalid. Request a new one.");
  if (!password) return fail(400, "Enter a new password.");
  const checked = validatePassword(password);
  if (checked.error) return fail(400, checked.error === "Enter a password." ? "Enter a new password." : checked.error);

  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT pr.token_hash, pr.user_id, pr.expires_at, pr.used_at, u.email
       FROM password_resets pr JOIN users u ON u.id = pr.user_id
      WHERE pr.token_hash = ?`
  )
    .bind(tokenHash)
    .first();

  const now = Date.now();
  if (!row || row.used_at || row.expires_at <= now) {
    return fail(400, "This reset link is invalid or has expired. Request a new one.");
  }

  const passwordHash = await hashPassword(password);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(passwordHash, row.user_id),
    env.DB.prepare("UPDATE password_resets SET used_at = ? WHERE token_hash = ?").bind(now, tokenHash),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(row.user_id),
  ]);

  const sessionToken = await createSession(env, row.user_id);
  return json(
    { user: { id: row.user_id, email: row.email } },
    200,
    { "set-cookie": sessionCookie(sessionToken, url, SESSION_TTL_SECONDS) }
  );
}

// ---------------------------------------------------------------------------
// List access helpers
// ---------------------------------------------------------------------------

async function getListAccess(env, userId, listId) {
  const row = await env.DB.prepare(
    `SELECT l.id, l.user_id AS owner_id, u.email AS owner_email,
            CASE WHEN l.user_id = ? THEN 1 ELSE 0 END AS is_owner
       FROM lists l JOIN users u ON u.id = l.user_id
      WHERE l.id = ?
        AND (l.user_id = ? OR EXISTS (SELECT 1 FROM list_shares s WHERE s.list_id = l.id AND s.user_id = ?))`
  )
    .bind(userId, listId, userId, userId)
    .first();
  if (!row) return null;
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerEmail: row.owner_email,
    isOwner: Boolean(row.is_owner),
  };
}

// ---------------------------------------------------------------------------
// List and item handlers (always scoped to lists the user owns or shares)
// ---------------------------------------------------------------------------

async function listAllLists(env, userId) {
  const [listsResult, itemsResult] = await env.DB.batch([
    env.DB.prepare(
      `SELECT l.id, l.name, l.created_at, l.updated_at, l.user_id AS owner_id,
              u.email AS owner_email,
              CASE WHEN l.user_id = ? THEN 1 ELSE 0 END AS is_owner
         FROM lists l JOIN users u ON u.id = l.user_id
        WHERE l.user_id = ?
           OR EXISTS (SELECT 1 FROM list_shares s WHERE s.list_id = l.id AND s.user_id = ?)
        ORDER BY CASE WHEN l.user_id = ? THEN 0 ELSE 1 END, l.created_at ASC`
    ).bind(userId, userId, userId, userId),
    env.DB.prepare(
      `SELECT i.id, i.list_id, i.text, i.done, i.due_date, i.position, i.created_at
         FROM items i
        WHERE i.list_id IN (
          SELECT id FROM lists WHERE user_id = ?
          UNION
          SELECT list_id FROM list_shares WHERE user_id = ?
        )
        ORDER BY i.position ASC, i.created_at ASC`
    ).bind(userId, userId),
  ]);

  const lists = listsResult.results || [];
  const items = itemsResult.results || [];
  const byList = new Map();
  for (const list of lists) {
    const isOwner = Boolean(list.is_owner);
    byList.set(list.id, {
      id: list.id,
      name: list.name,
      createdAt: list.created_at,
      isOwner,
      sharedBy: isOwner ? null : list.owner_email,
      items: [],
      openCount: 0,
    });
  }
  for (const item of items) {
    const list = byList.get(item.list_id);
    if (!list) continue;
    const done = Boolean(item.done);
    list.items.push({
      id: item.id,
      text: item.text,
      done,
      dueDate: item.due_date || null,
      createdAt: item.created_at,
    });
    if (!done) list.openCount += 1;
  }
  return [...byList.values()];
}

async function handleCreateList(request, env, user) {
  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");
  const checked = validateListName(body.name);
  if (checked.error) return fail(400, checked.error);

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare("INSERT INTO lists (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, user.id, checked.name, now, now)
    .run();
  return json(
    { list: { id, name: checked.name, createdAt: now, isOwner: true, sharedBy: null, items: [], openCount: 0 } },
    201
  );
}

async function handleRenameList(request, env, user, listId) {
  const access = await getListAccess(env, user.id, listId);
  if (!access) return fail(404, "List not found.");
  if (!access.isOwner) return fail(403, "Only the list owner can rename this list.");

  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");
  const checked = validateListName(body.name);
  if (checked.error) return fail(400, checked.error);

  await env.DB.prepare("UPDATE lists SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(checked.name, Date.now(), listId, user.id)
    .run();
  return json({ list: { id: listId, name: checked.name } });
}

async function handleDeleteList(env, user, listId) {
  const access = await getListAccess(env, user.id, listId);
  if (!access) return fail(404, "List not found.");
  if (!access.isOwner) return fail(403, "Only the list owner can delete this list.");

  await env.DB.batch([
    env.DB.prepare("DELETE FROM list_shares WHERE list_id = ?").bind(listId),
    env.DB.prepare("DELETE FROM items WHERE list_id = ?").bind(listId),
    env.DB.prepare("DELETE FROM lists WHERE id = ? AND user_id = ?").bind(listId, user.id),
  ]);
  return json({ ok: true });
}

async function handleCreateItem(request, env, user, listId) {
  const access = await getListAccess(env, user.id, listId);
  if (!access) return fail(404, "List not found.");

  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");
  const checked = validateItemText(body.text);
  if (checked.error) return fail(400, checked.error);
  const due = validateDueDate(body.dueDate);
  if (due.error) return fail(400, due.error);

  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO items (id, list_id, text, done, due_date, position, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, COALESCE((SELECT MAX(position) + 1 FROM items WHERE list_id = ?), 0), ?, ?)`
  )
    .bind(id, listId, checked.text, due.dueDate, listId, now, now)
    .run();
  return json(
    { item: { id, listId, text: checked.text, done: false, dueDate: due.dueDate, createdAt: now } },
    201
  );
}

async function handleUpdateItem(request, env, user, itemId) {
  const existing = await env.DB.prepare(
    "SELECT id, list_id, text, done, due_date FROM items WHERE id = ?"
  )
    .bind(itemId)
    .first();
  if (!existing) return fail(404, "Item not found.");
  const access = await getListAccess(env, user.id, existing.list_id);
  if (!access) return fail(404, "Item not found.");

  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");

  let text = existing.text;
  let done = Boolean(existing.done);
  let dueDate = existing.due_date || null;
  let changed = false;

  if (body.text !== undefined) {
    const checked = validateItemText(body.text);
    if (checked.error) return fail(400, checked.error);
    text = checked.text;
    changed = true;
  }
  if (body.done !== undefined) {
    if (typeof body.done !== "boolean") return fail(400, "Invalid request.");
    done = body.done;
    changed = true;
  }
  if (body.dueDate !== undefined) {
    const checked = validateDueDate(body.dueDate);
    if (checked.error) return fail(400, checked.error);
    dueDate = checked.dueDate;
    changed = true;
  }
  if (!changed) return fail(400, "Invalid request.");

  await env.DB.prepare("UPDATE items SET text = ?, done = ?, due_date = ?, updated_at = ? WHERE id = ?")
    .bind(text, done ? 1 : 0, dueDate, Date.now(), itemId)
    .run();
  return json({ item: { id: itemId, listId: existing.list_id, text, done, dueDate } });
}

async function handleDeleteItem(env, user, itemId) {
  const item = await env.DB.prepare("SELECT id, list_id FROM items WHERE id = ?").bind(itemId).first();
  if (!item) return fail(404, "Item not found.");
  const access = await getListAccess(env, user.id, item.list_id);
  if (!access) return fail(404, "Item not found.");

  await env.DB.prepare("DELETE FROM items WHERE id = ?").bind(itemId).run();
  return json({ ok: true });
}

async function handleReorderItems(request, env, user, listId) {
  const access = await getListAccess(env, user.id, listId);
  if (!access) return fail(404, "List not found.");

  const body = await readJson(request);
  if (!body || !Array.isArray(body.itemIds)) return fail(400, "Invalid request.");
  const ids = body.itemIds;
  if (ids.length > 500) return fail(400, "Invalid request.");
  if (!ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 100)) {
    return fail(400, "Invalid request.");
  }
  if (new Set(ids).size !== ids.length) return fail(400, "Invalid request.");

  const rows = await env.DB.prepare("SELECT id FROM items WHERE list_id = ?").bind(listId).all();
  const existing = new Set((rows.results || []).map((r) => r.id));
  if (ids.length !== existing.size || !ids.every((id) => existing.has(id))) {
    return fail(400, "The item order does not match the list. Reload and try again.");
  }

  const now = Date.now();
  if (ids.length > 0) {
    await env.DB.batch(
      ids.map((id, index) =>
        env.DB.prepare("UPDATE items SET position = ?, updated_at = ? WHERE id = ? AND list_id = ?").bind(
          index,
          now,
          id,
          listId
        )
      )
    );
  }
  return json({ ok: true, order: ids });
}

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

async function handleListShares(env, user, listId) {
  const access = await getListAccess(env, user.id, listId);
  if (!access) return fail(404, "List not found.");
  if (!access.isOwner) return fail(403, "Only the list owner can manage sharing.");

  const rows = await env.DB.prepare(
    `SELECT s.user_id, u.email, s.created_at
       FROM list_shares s JOIN users u ON u.id = s.user_id
      WHERE s.list_id = ?
      ORDER BY s.created_at ASC`
  )
    .bind(listId)
    .all();
  const shares = (rows.results || []).map((r) => ({ userId: r.user_id, email: r.email }));
  return json({ shares });
}

async function handleAddShare(request, env, user, listId) {
  const access = await getListAccess(env, user.id, listId);
  if (!access) return fail(404, "List not found.");
  if (!access.isOwner) return fail(403, "Only the list owner can manage sharing.");

  const body = await readJson(request);
  if (!body) return fail(400, "Invalid request.");
  const email = normalizeEmail(body.email);
  if (!email) return fail(400, "Enter the email address of the person.");
  if (email.length > 254 || !EMAIL_RE.test(email)) return fail(400, "Enter a valid email address.");
  if (email === normalizeEmail(user.email)) return fail(400, "You cannot share a list with yourself.");

  const target = await env.DB.prepare("SELECT id, email FROM users WHERE email = ?").bind(email).first();
  if (!target) return fail(404, "No account uses that email. Ask them to create an account first.");

  const countRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM list_shares WHERE list_id = ?").bind(listId).first();
  if (countRow && Number(countRow.n) >= 20) return fail(400, "This list already has the maximum number of people.");

  await env.DB.prepare("INSERT OR IGNORE INTO list_shares (list_id, user_id, created_at) VALUES (?, ?, ?)")
    .bind(listId, target.id, Date.now())
    .run();
  return json({ share: { userId: target.id, email: target.email } }, 201);
}

async function handleRemoveShare(env, user, listId, targetUserId) {
  const access = await getListAccess(env, user.id, listId);
  if (!access) return fail(404, "List not found.");
  if (!access.isOwner) return fail(403, "Only the list owner can manage sharing.");

  const result = await env.DB.prepare("DELETE FROM list_shares WHERE list_id = ? AND user_id = ?")
    .bind(listId, targetUserId)
    .run();
  if (!result.meta || result.meta.changes === 0) return fail(404, "That person does not have access.");
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

async function handleApi(request, env, url) {
  const { pathname } = url;
  const method = request.method.toUpperCase();

  // CSRF protection: state-changing browser requests must come from this site.
  if (method !== "GET" && method !== "HEAD") {
    const origin = request.headers.get("origin");
    if (origin) {
      let sameOrigin = false;
      try {
        sameOrigin = new URL(origin).host === url.host;
      } catch {
        sameOrigin = false;
      }
      if (!sameOrigin) return fail(403, "Cross-site requests are not allowed.");
    }
    const fetchSite = request.headers.get("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return fail(403, "Cross-site requests are not allowed.");
    }
  }

  if (pathname === "/api/auth/signup" && method === "POST") return handleSignup(request, env, url);
  if (pathname === "/api/auth/login" && method === "POST") return handleLogin(request, env, url);
  if (pathname === "/api/auth/logout" && method === "POST") return handleLogout(request, env, url);
  if (pathname === "/api/auth/forgot" && method === "POST") return handleForgotPassword(request, env, url);
  if (pathname === "/api/auth/reset" && method === "POST") return handleResetPassword(request, env, url);

  const user = await getSessionUser(request, env);

  if (pathname === "/api/auth/me" && method === "GET") {
    if (!user) return fail(401, "Not signed in.");
    return json({ user });
  }

  // Everything below needs a signed-in user.
  if (!user) return fail(401, "Not signed in. Please log in.");

  if (pathname === "/api/lists" && method === "GET") {
    return json({ lists: await listAllLists(env, user.id) });
  }
  if (pathname === "/api/lists" && method === "POST") {
    return handleCreateList(request, env, user);
  }

  const listMatch = pathname.match(/^\/api\/lists\/([^/]+)$/);
  if (listMatch) {
    let listId;
    try {
      listId = decodeURIComponent(listMatch[1]);
    } catch {
      return fail(404, "Not found.");
    }
    if (method === "PATCH") return handleRenameList(request, env, user, listId);
    if (method === "DELETE") return handleDeleteList(env, user, listId);
  }

  const listItemsMatch = pathname.match(/^\/api\/lists\/([^/]+)\/items$/);
  if (listItemsMatch && method === "POST") {
    let listId;
    try {
      listId = decodeURIComponent(listItemsMatch[1]);
    } catch {
      return fail(404, "Not found.");
    }
    return handleCreateItem(request, env, user, listId);
  }

  const reorderMatch = pathname.match(/^\/api\/lists\/([^/]+)\/reorder$/);
  if (reorderMatch && method === "POST") {
    let listId;
    try {
      listId = decodeURIComponent(reorderMatch[1]);
    } catch {
      return fail(404, "Not found.");
    }
    return handleReorderItems(request, env, user, listId);
  }

  const sharesMatch = pathname.match(/^\/api\/lists\/([^/]+)\/shares$/);
  if (sharesMatch) {
    let listId;
    try {
      listId = decodeURIComponent(sharesMatch[1]);
    } catch {
      return fail(404, "Not found.");
    }
    if (method === "GET") return handleListShares(env, user, listId);
    if (method === "POST") return handleAddShare(request, env, user, listId);
  }

  const shareMatch = pathname.match(/^\/api\/lists\/([^/]+)\/shares\/([^/]+)$/);
  if (shareMatch && method === "DELETE") {
    let listId;
    let targetUserId;
    try {
      listId = decodeURIComponent(shareMatch[1]);
      targetUserId = decodeURIComponent(shareMatch[2]);
    } catch {
      return fail(404, "Not found.");
    }
    return handleRemoveShare(env, user, listId, targetUserId);
  }

  const itemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
  if (itemMatch) {
    let itemId;
    try {
      itemId = decodeURIComponent(itemMatch[1]);
    } catch {
      return fail(404, "Not found.");
    }
    if (method === "PATCH") return handleUpdateItem(request, env, user, itemId);
    if (method === "DELETE") return handleDeleteItem(env, user, itemId);
  }

  if (pathname.startsWith("/api/")) return fail(404, "Not found.");
  return fail(405, "Method not allowed.");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      try {
        await ensureSchema(env);
        return await handleApi(request, env, url);
      } catch (err) {
        console.error("API error:", err && err.stack ? err.stack : err);
        return fail(500, "Something went wrong on our side. Please try again.");
      }
    }

    // Static front-end (index.html, app.js, styles.css) served by the assets binding.
    return env.ASSETS.fetch(request);
  },
};
