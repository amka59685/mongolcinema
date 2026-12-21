import { randomBytes, scrypt as scryptCallback, createHash, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scrypt = promisify(scryptCallback);
const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14;
const PASSWORD_MIN_LENGTH = 12;

export const PLANS = [
  { id: "free", name: "Үнэгүй", price: 0, period: "Үүрд", quality: "Стандарт", ads: true, badge: false, description: "Үнэгүй киног үзэж эхлээрэй.", features: ["Үнэгүй киноны сонголт", "Стандарт чанар", "Зар сурталчилгаатай"] },
  { id: "premium", name: "Премиум", price: 9900, period: "сар", quality: "HD", ads: false, badge: false, description: "Бүх премиум киног саадгүй үзээрэй.", features: ["Бүх премиум кино", "HD чанар", "Зар сурталчилгаагүй"] },
  { id: "vip", name: "VIP", price: 19900, period: "сар", quality: "Full HD", ads: false, badge: true, description: "Кино сонирхогчдод зориулсан бүрэн эрх.", features: ["Бүх кино", "Full HD чанар", "Зар сурталчилгаагүй", "VIP гишүүний тэмдэг"] }
];

const MOVIES = [
  { id: "steppe-morning", title: "Талын өглөө", genre: "Драм", year: 2025, access: "free", symbol: "Ө", color: "sand" },
  { id: "blue-horizon", title: "Хөх хаяа", genre: "Адал явдалт", year: 2024, access: "free", symbol: "Х", color: "blue" },
  { id: "last-ger", title: "Сүүлчийн гэр", genre: "Гэр бүлийн", year: 2025, access: "free", symbol: "С", color: "rust" },
  { id: "echo-of-mountains", title: "Уулсын цуурай", genre: "Триллер", year: 2025, access: "premium", symbol: "У", color: "plum" },
  { id: "winter-road", title: "Өвлийн зам", genre: "Драм", year: 2024, access: "premium", symbol: "Ө", color: "ice" },
  { id: "silent-guest", title: "Дуугүй зочин", genre: "Нууцлаг", year: 2025, access: "premium", symbol: "Д", color: "night" },
  { id: "golden-eagle", title: "Алтан бүргэд", genre: "Адал явдалт", year: 2025, access: "vip", symbol: "А", color: "gold" },
  { id: "blue-throne", title: "Хөх сэнтий", genre: "Түүхэн", year: 2024, access: "vip", symbol: "Х", color: "royal" }
];

const PLAN_RANK = { free: 0, premium: 1, vip: 2 };
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml"
};

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function cookieValue(request, name) {
  const cookie = request.headers.cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : null;
}

function json(response, status, value, headers = {}) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  response.end(JSON.stringify(value));
}

function now() {
  return new Date().toISOString();
}

function normalizedEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validEmail(value) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function createSchema(database) {
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      plan_id TEXT NOT NULL CHECK (plan_id IN ('free', 'premium', 'vip')),
      status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'cancelled')),
      starts_at TEXT NOT NULL,
      expires_at TEXT,
      payment_id TEXT
    );
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      plan_id TEXT NOT NULL CHECK (plan_id IN ('premium', 'vip')),
      amount INTEGER NOT NULL CHECK (amount > 0),
      currency TEXT NOT NULL DEFAULT 'MNT' CHECK (currency = 'MNT'),
      status TEXT NOT NULL CHECK (status IN ('pending', 'successful', 'failed')),
      created_at TEXT NOT NULL,
      verified_at TEXT,
      verified_by TEXT REFERENCES users(id),
      gateway_reference TEXT,
      admin_note TEXT
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL REFERENCES users(id),
      payment_id TEXT NOT NULL REFERENCES payments(id),
      action TEXT NOT NULL,
      reference TEXT,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS subscription_audit (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL REFERENCES users(id),
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
      action TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS subscriptions_user_idx ON subscriptions(user_id, starts_at DESC);
    CREATE INDEX IF NOT EXISTS payments_user_idx ON payments(user_id, created_at DESC);
  `);
}

async function passwordHash(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return `${salt.toString("hex")}:${Buffer.from(derived).toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
  const [saltHex, hashHex] = storedHash.split(":");
  if (!saltHex || !hashHex) return false;
  const derived = Buffer.from(await scrypt(password, Buffer.from(saltHex, "hex"), 64));
  return safeEqual(derived.toString("hex"), hashHex);
}

function subscriptionFor(database, userId) {
  const timestamp = now();
  database.prepare("UPDATE subscriptions SET status = 'expired' WHERE user_id = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?").run(userId, timestamp);
  const subscription = database.prepare("SELECT plan_id, status, starts_at, expires_at FROM subscriptions WHERE user_id = ? AND status = 'active' ORDER BY starts_at DESC LIMIT 1").get(userId);
  if (!subscription) return { planId: "free", status: "active", startsAt: null, expiresAt: null };
  return { planId: subscription.plan_id, status: subscription.status, startsAt: subscription.starts_at, expiresAt: subscription.expires_at };
}

function publicUser(database, user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    subscription: subscriptionFor(database, user.id)
  };
}

function setSessionCookie(response, token, production) {
  const secure = production ? "; Secure" : "";
  response.setHeader("set-cookie", `mc_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`);
}

function clearSessionCookie(response, production) {
  const secure = production ? "; Secure" : "";
  response.setHeader("set-cookie", `mc_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function requestUser(database, request) {
  const token = cookieValue(request, "mc_session");
  if (!token || token.length > 200) return null;
  const session = database.prepare("SELECT user_id, csrf_token FROM sessions WHERE token_hash = ? AND expires_at > ?").get(hash(token), now());
  if (!session) return null;
  const user = database.prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(session.user_id);
  return user ? { ...user, csrfToken: session.csrf_token } : null;
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16_384) throw Object.assign(new Error("Хүсэлтийн хэмжээ хэтэрсэн байна."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("Хүсэлтийн мэдээлэл буруу байна."), { status: 400 });
  }
}

function checkOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function checkCsrf(request, user) {
  return Boolean(user && request.headers["x-csrf-token"] && safeEqual(request.headers["x-csrf-token"], user.csrfToken));
}

function paymentInstructionsFor(config) {
  return config.paymentInstructions || "Төлбөрийн хэрэгсэл одоогоор холбогдоогүй байна. Банкны дансны мэдээлэл эсвэл QR кодыг тохируулахаас өмнө мөнгө шилжүүлэхгүй байна уу.";
}

function safePayment(payment) {
  return {
    id: payment.id,
    planId: payment.plan_id,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    createdAt: payment.created_at,
    verifiedAt: payment.verified_at,
    gatewayReference: payment.gateway_reference
  };
}

export async function createApplication(options = {}) {
  const dataDirectory = resolve(options.dataDirectory || process.env.DATA_DIR || join(ROOT, "data"));
  mkdirSync(dataDirectory, { recursive: true });
  const database = new DatabaseSync(join(dataDirectory, "mongolcinema.sqlite"));
  createSchema(database);
  const config = {
    adminEmail: normalizedEmail(options.adminEmail ?? process.env.ADMIN_EMAIL),
    adminPassword: options.adminPassword ?? process.env.ADMIN_PASSWORD,
    paymentInstructions: options.paymentInstructions ?? process.env.PAYMENT_INSTRUCTIONS ?? "",
    production: options.production ?? process.env.NODE_ENV === "production"
  };

  if (config.production && !config.adminEmail && !config.adminPassword && !database.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get()) {
    database.close();
    throw Object.assign(new Error("Үйлдвэрлэлийн эхний тохиргоонд ADMIN_EMAIL болон ADMIN_PASSWORD шаардлагатай."), {
      code: "ADMIN_BOOTSTRAP_REQUIRED"
    });
  }

  if (config.adminEmail || config.adminPassword) {
    if (!validEmail(config.adminEmail) || typeof config.adminPassword !== "string" || config.adminPassword.length < PASSWORD_MIN_LENGTH) {
      database.close();
      throw new Error("ADMIN_EMAIL болон дор хаяж 12 тэмдэгттэй ADMIN_PASSWORD-г зөв тохируулна уу.");
    }
    const existing = database.prepare("SELECT id FROM users WHERE email = ?").get(config.adminEmail);
    if (!existing) {
      database.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)").run(
        randomBytes(16).toString("hex"),
        config.adminEmail,
        "Администратор",
        await passwordHash(config.adminPassword),
        now()
      );
    } else {
      database.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(existing.id);
    }
  }

  const attempts = new Map();
  const server = createServer(async (request, response) => {
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("x-frame-options", "DENY");
    response.setHeader("referrer-policy", "strict-origin-when-cross-origin");
    response.setHeader("content-security-policy", "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    const path = url.pathname;
    const method = request.method || "GET";

    try {
      if (path.startsWith("/api/") && !checkOrigin(request) && !["GET", "HEAD", "OPTIONS"].includes(method)) {
        return json(response, 403, { error: "Хүсэлтийн эх сурвалжийг зөвшөөрөхгүй байна." });
      }

      if (method === "GET" && path === "/api/health") return json(response, 200, { status: "ok" });
      if (method === "GET" && path === "/api/plans") return json(response, 200, { plans: PLANS });

      const currentUser = requestUser(database, request);

      if (method === "GET" && path === "/api/session") {
        return json(response, 200, { user: currentUser ? publicUser(database, currentUser) : null, csrfToken: currentUser?.csrfToken || null });
      }

      if (method === "POST" && (path === "/api/auth/register" || path === "/api/auth/login")) {
        const address = request.socket.remoteAddress || "unknown";
        const recent = attempts.get(address)?.filter((time) => Date.now() - time < 15 * 60_000) || [];
        if (recent.length >= 12) return json(response, 429, { error: "Хэт олон оролдлого хийсэн байна. Түр хүлээгээд дахин оролдоно уу." });
        recent.push(Date.now());
        attempts.set(address, recent);

        const body = await readJson(request);
        const email = normalizedEmail(body.email);
        if (!validEmail(email)) return json(response, 400, { error: "Зөв имэйл хаяг оруулна уу." });
        if (typeof body.password !== "string" || body.password.length < PASSWORD_MIN_LENGTH || body.password.length > 256) {
          return json(response, 400, { error: `Нууц үг ${PASSWORD_MIN_LENGTH}–256 тэмдэгт байх шаардлагатай.` });
        }

        if (path.endsWith("register")) {
          if (typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 80) {
            return json(response, 400, { error: "Нэрээ 2–80 тэмдэгтээр оруулна уу." });
          }
          if (database.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
            return json(response, 409, { error: "Энэ имэйлээр бүртгэл үүссэн байна." });
          }
          const user = { id: randomBytes(16).toString("hex"), email, name: body.name.trim(), role: "member" };
          database.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'member', ?)").run(user.id, email, user.name, await passwordHash(body.password), now());
          const token = randomBytes(32).toString("base64url");
          const csrfToken = randomBytes(24).toString("base64url");
          database.prepare("INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)").run(hash(token), user.id, csrfToken, new Date(Date.now() + SESSION_TTL_MS).toISOString());
          setSessionCookie(response, token, config.production);
          return json(response, 201, { user: publicUser(database, user), csrfToken });
        }

        const user = database.prepare("SELECT id, email, name, password_hash, role FROM users WHERE email = ?").get(email);
        const passwordValid = user ? await verifyPassword(body.password, user.password_hash) : await verifyPassword(body.password, "00000000000000000000000000000000:00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000");
        if (!user || !passwordValid) return json(response, 401, { error: "Имэйл эсвэл нууц үг буруу байна." });
        const token = randomBytes(32).toString("base64url");
        const csrfToken = randomBytes(24).toString("base64url");
        database.prepare("INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)").run(hash(token), user.id, csrfToken, new Date(Date.now() + SESSION_TTL_MS).toISOString());
        setSessionCookie(response, token, config.production);
        return json(response, 200, { user: publicUser(database, user), csrfToken });
      }

      if (method === "POST" && path === "/api/auth/logout") {
        if (!currentUser) {
          clearSessionCookie(response, config.production);
          return json(response, 200, { ok: true });
        }
        if (!checkCsrf(request, currentUser)) return json(response, 403, { error: "Хамгаалалтын токен буруу байна." });
        database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash(cookieValue(request, "mc_session")));
        clearSessionCookie(response, config.production);
        return json(response, 200, { ok: true });
      }

      if (method === "GET" && path === "/api/movies") {
        const membership = currentUser ? subscriptionFor(database, currentUser.id).planId : "free";
        const movies = MOVIES.map((movie) => ({ ...movie, locked: PLAN_RANK[membership] < PLAN_RANK[movie.access] }));
        return json(response, 200, { movies });
      }

      const movieMatch = path.match(/^\/api\/movies\/([a-z0-9-]+)\/watch$/);
      if (method === "GET" && movieMatch) {
        if (!currentUser) return json(response, 401, { error: "Кино үзэхийн тулд нэвтэрнэ үү." });
        const movie = MOVIES.find((item) => item.id === movieMatch[1]);
        if (!movie) return json(response, 404, { error: "Кино олдсонгүй." });
        const membership = subscriptionFor(database, currentUser.id).planId;
        if (PLAN_RANK[membership] < PLAN_RANK[movie.access]) {
          return json(response, 403, { error: "Энэ киног үзэхийн тулд эрхээ ахиулна уу." });
        }
        return json(response, 503, { error: "Кино дамжуулах эх сурвалж хараахан тохируулаагүй байна." });
      }

      if (method === "POST" && path === "/api/subscriptions") {
        if (!currentUser) return json(response, 401, { error: "Эхлээд нэвтэрнэ үү." });
        if (!checkCsrf(request, currentUser)) return json(response, 403, { error: "Хамгаалалтын токен буруу байна." });
        const body = await readJson(request);
        const plan = PLANS.find((item) => item.id === body.planId);
        if (!plan) return json(response, 400, { error: "Сонгосон багц олдсонгүй." });
        if (plan.id === "free") {
          const timestamp = now();
          database.exec("BEGIN IMMEDIATE");
          try {
            database.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE user_id = ? AND status = 'active'").run(currentUser.id);
            database.prepare("INSERT INTO subscriptions (id, user_id, plan_id, status, starts_at, expires_at) VALUES (?, ?, 'free', 'active', ?, NULL)").run(randomBytes(16).toString("hex"), currentUser.id, timestamp);
            database.exec("COMMIT");
          } catch (error) {
            database.exec("ROLLBACK");
            throw error;
          }
          return json(response, 201, { subscription: subscriptionFor(database, currentUser.id) });
        }
        const paymentId = randomBytes(16).toString("hex");
        database.prepare("INSERT INTO payments (id, user_id, plan_id, amount, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)").run(paymentId, currentUser.id, plan.id, plan.price, now());
        return json(response, 201, {
          payment: safePayment(database.prepare("SELECT * FROM payments WHERE id = ?").get(paymentId)),
          instructions: paymentInstructionsFor(config),
          paymentMethodConfigured: Boolean(config.paymentInstructions)
        });
      }

      if (method === "GET" && path === "/api/dashboard") {
        if (!currentUser) return json(response, 401, { error: "Эхлээд нэвтэрнэ үү." });
        const payments = database.prepare("SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 100").all(currentUser.id).map(safePayment);
        return json(response, 200, { user: publicUser(database, currentUser), payments });
      }

      if (path.startsWith("/api/admin/")) {
        if (!currentUser || currentUser.role !== "admin") return json(response, 403, { error: "Администраторын эрх шаардлагатай." });
        if (method !== "GET" && !checkCsrf(request, currentUser)) return json(response, 403, { error: "Хамгаалалтын токен буруу байна." });

        if (method === "GET" && path === "/api/admin/payments") {
          database.prepare("UPDATE subscriptions SET status = 'expired' WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?").run(now());
          const payments = database.prepare(`
            SELECT payments.*, users.email, users.name
            FROM payments JOIN users ON users.id = payments.user_id
            ORDER BY CASE payments.status WHEN 'pending' THEN 0 ELSE 1 END, payments.created_at DESC
            LIMIT 200
          `).all().map((payment) => ({ ...safePayment(payment), email: payment.email, name: payment.name }));
          const counts = database.prepare("SELECT status, COUNT(*) AS count FROM payments GROUP BY status").all();
          const subscriptions = database.prepare(`
            SELECT subscriptions.id, subscriptions.user_id, subscriptions.plan_id, subscriptions.status,
              subscriptions.starts_at, subscriptions.expires_at, users.email, users.name
            FROM subscriptions JOIN users ON users.id = subscriptions.user_id
            WHERE subscriptions.status = 'active'
            ORDER BY subscriptions.expires_at IS NULL, subscriptions.expires_at ASC
            LIMIT 200
          `).all();
          return json(response, 200, { payments, counts, subscriptions });
        }

        const adminPaymentMatch = path.match(/^\/api\/admin\/payments\/([a-f0-9]+)$/);
        if (method === "PATCH" && adminPaymentMatch) {
          const body = await readJson(request);
          const payment = database.prepare("SELECT * FROM payments WHERE id = ?").get(adminPaymentMatch[1]);
          if (!payment) return json(response, 404, { error: "Төлбөр олдсонгүй." });
          if (payment.status !== "pending") return json(response, 409, { error: "Зөвхөн хүлээгдэж буй төлбөрийг шийдвэрлэнэ." });
          if (!["successful", "failed"].includes(body.status)) return json(response, 400, { error: "Төлөвийг амжилттай эсвэл амжилтгүй гэж сонгоно уу." });
          const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
          const reference = typeof body.gatewayReference === "string" ? body.gatewayReference.trim().slice(0, 160) : "";
          if (!note) return json(response, 400, { error: "Баталгаажуулалтын тэмдэглэл оруулна уу." });
          if (body.status === "successful" && !reference) return json(response, 400, { error: "Амжилттай төлбөрт gateway эсвэл банкны гүйлгээний дугаар заавал шаардлагатай." });

          database.exec("BEGIN IMMEDIATE");
          try {
            const verifiedAt = now();
            const updated = database.prepare("UPDATE payments SET status = ?, verified_at = ?, verified_by = ?, gateway_reference = ?, admin_note = ? WHERE id = ? AND status = 'pending'").run(body.status, verifiedAt, currentUser.id, reference || null, note, payment.id);
            if (updated.changes !== 1) throw Object.assign(new Error("Төлбөр аль хэдийн шийдвэрлэгдсэн байна."), { status: 409 });
            if (body.status === "successful") {
              const active = database.prepare("SELECT expires_at FROM subscriptions WHERE user_id = ? AND status = 'active' AND plan_id IN ('premium', 'vip') ORDER BY expires_at DESC LIMIT 1").get(payment.user_id);
              const startsAt = now();
              const baseDate = active?.expires_at && active.expires_at > startsAt ? new Date(active.expires_at) : new Date(startsAt);
              const expiresAt = new Date(baseDate.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
              database.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE user_id = ? AND status = 'active'").run(payment.user_id);
              database.prepare("INSERT INTO subscriptions (id, user_id, plan_id, status, starts_at, expires_at, payment_id) VALUES (?, ?, ?, 'active', ?, ?, ?)").run(randomBytes(16).toString("hex"), payment.user_id, payment.plan_id, startsAt, expiresAt, payment.id);
            }
            database.prepare("INSERT INTO audit_log (id, actor_id, payment_id, action, reference, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(randomBytes(16).toString("hex"), currentUser.id, payment.id, body.status, reference || null, note, verifiedAt);
            database.exec("COMMIT");
          } catch (error) {
            database.exec("ROLLBACK");
            throw error;
          }
          return json(response, 200, { payment: safePayment(database.prepare("SELECT * FROM payments WHERE id = ?").get(payment.id)) });
        }
        const adminSubscriptionMatch = path.match(/^\/api\/admin\/subscriptions\/([a-f0-9]+)$/);
        if (method === "PATCH" && adminSubscriptionMatch) {
          const body = await readJson(request);
          const subscription = database.prepare("SELECT * FROM subscriptions WHERE id = ?").get(adminSubscriptionMatch[1]);
          if (!subscription) return json(response, 404, { error: "Гишүүнчлэл олдсонгүй." });
          if (subscription.status !== "active") return json(response, 409, { error: "Зөвхөн идэвхтэй гишүүнчлэлийг цуцална." });
          const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
          if (body.status !== "cancelled" || !note) return json(response, 400, { error: "Цуцлах хүсэлт болон шалтгааныг оруулна уу." });
          const cancelledAt = now();
          database.exec("BEGIN IMMEDIATE");
          try {
            const updated = database.prepare("UPDATE subscriptions SET status = 'cancelled' WHERE id = ? AND status = 'active'").run(subscription.id);
            if (updated.changes !== 1) throw Object.assign(new Error("Гишүүнчлэл аль хэдийн шийдвэрлэгдсэн байна."), { status: 409 });
            database.prepare("INSERT INTO subscription_audit (id, actor_id, subscription_id, action, note, created_at) VALUES (?, ?, ?, 'cancelled', ?, ?)").run(randomBytes(16).toString("hex"), currentUser.id, subscription.id, note, cancelledAt);
            database.exec("COMMIT");
          } catch (error) {
            database.exec("ROLLBACK");
            throw error;
          }
          return json(response, 200, { ok: true, subscription: { id: subscription.id, status: "cancelled" } });
        }
        return json(response, 404, { error: "Администраторын хүсэлт олдсонгүй." });
      }

      if (path.startsWith("/api/")) return json(response, 404, { error: "Хүсэлт олдсонгүй." });
      if (!["GET", "HEAD"].includes(method)) return json(response, 405, { error: "Энэ үйлдлийг зөвшөөрөхгүй байна." });

      const relativePath = path === "/" ? "index.html" : normalize(decodeURIComponent(path).replace(/^\/+/, ""));
      const filePath = resolve(PUBLIC_DIR, relativePath);
      if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${sep}`)) return json(response, 404, { error: "Файл олдсонгүй." });
      try {
        if (!statSync(filePath).isFile()) return json(response, 404, { error: "Файл олдсонгүй." });
        response.writeHead(200, { "content-type": MIME_TYPES[extname(filePath)] || "application/octet-stream", "cache-control": "no-cache" });
        response.end(method === "HEAD" ? undefined : readFileSync(filePath));
      } catch {
        return json(response, 404, { error: "Файл олдсонгүй." });
      }
    } catch (error) {
      if (!response.headersSent) json(response, error.status || 500, { error: error.status ? error.message : "Серверийн алдаа гарлаа." });
      else response.end();
    }
  });

  return { server, database, config };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server } = await createApplication();
  const port = Number(process.env.PORT || 3000);
  server.listen(port, "0.0.0.0", () => console.log(`Mongol Cinema is listening on port ${port}`));
}
