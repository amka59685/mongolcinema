import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApplication } from "../server.mjs";
import { createVercelHandler } from "../api/index.mjs";
import vercelConfig from "../vercel.json" with { type: "json" };

let server;
let database;
let baseUrl;
let dataDirectory;
let memberCookie;
let memberCsrf;
let adminCookie;
let adminCsrf;
let paymentId;

async function request(path, { cookie, csrf, ...options } = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.cookie = cookie;
  if (csrf) headers["x-csrf-token"] = csrf;
  if (options.body && !headers["content-type"]) headers["content-type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = undefined; }
  return { response, data, text };
}

function credentials(email, password, name) {
  return JSON.stringify({ email, password, ...(name ? { name } : {}) });
}

before(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "mongolcinema-test-"));
  ({ server, database } = await createApplication({
    dataDirectory,
    adminEmail: "admin@example.mn",
    adminPassword: "a-very-long-admin-password",
    paymentInstructions: ""
  }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const registration = await request("/api/auth/register", {
    method: "POST",
    body: credentials("member@example.mn", "a-very-long-member-password", "Кино сонирхогч")
  });
  assert.equal(registration.response.status, 201);
  memberCookie = registration.response.headers.get("set-cookie").split(";")[0];
  memberCsrf = registration.data.csrfToken;
});

after(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  database?.close();
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true });
});

test("pricing, payment requests, and movie entitlements are safe by default", async () => {
  const plans = await request("/api/plans");
  assert.deepEqual(plans.data.plans.map(({ id, price }) => [id, price]), [["free", 0], ["premium", 9900], ["vip", 19900]]);

  const payment = await request("/api/subscriptions", {
    method: "POST",
    cookie: memberCookie,
    csrf: memberCsrf,
    body: JSON.stringify({ planId: "premium" })
  });
  assert.equal(payment.response.status, 201);
  assert.equal(payment.data.payment.status, "pending");
  assert.equal(payment.data.payment.amount, 9900);
  assert.equal(payment.data.paymentMethodConfigured, false);
  paymentId = payment.data.payment.id;

  const blocked = await request("/api/movies/echo-of-mountains/watch", { cookie: memberCookie });
  assert.equal(blocked.response.status, 403);
  const dashboard = await request("/api/dashboard", { cookie: memberCookie });
  assert.equal(dashboard.data.payments[0].status, "pending");

  const withoutCsrf = await request("/api/subscriptions", {
    method: "POST",
    cookie: memberCookie,
    body: JSON.stringify({ planId: "vip" })
  });
  assert.equal(withoutCsrf.response.status, 403);
});

test("only an administrator can verify a payment with a real reference", async () => {
  const denied = await request("/api/admin/payments");
  assert.equal(denied.response.status, 403);

  const login = await request("/api/auth/login", {
    method: "POST",
    body: credentials("admin@example.mn", "a-very-long-admin-password")
  });
  assert.equal(login.response.status, 200);
  adminCookie = login.response.headers.get("set-cookie").split(";")[0];
  adminCsrf = login.data.csrfToken;

  const missingReference = await request(`/api/admin/payments/${paymentId}`, {
    method: "PATCH",
    cookie: adminCookie,
    csrf: adminCsrf,
    body: JSON.stringify({ status: "successful", note: "Гүйлгээг нягталсан" })
  });
  assert.equal(missingReference.response.status, 400);

  const approved = await request(`/api/admin/payments/${paymentId}`, {
    method: "PATCH",
    cookie: adminCookie,
    csrf: adminCsrf,
    body: JSON.stringify({ status: "successful", gatewayReference: "BANK-2025-0001", note: "Банкны хуулгатай тулгасан" })
  });
  assert.equal(approved.response.status, 200);
  assert.equal(approved.data.payment.status, "successful");
  assert.equal(approved.data.payment.gatewayReference, "BANK-2025-0001");

  const dashboard = await request("/api/dashboard", { cookie: memberCookie });
  assert.equal(dashboard.data.user.subscription.planId, "premium");
  assert.ok(dashboard.data.user.subscription.expiresAt);
  assert.equal(dashboard.data.payments[0].status, "successful");
  const adminDashboard = await request("/api/admin/payments", { cookie: adminCookie });
  assert.equal(adminDashboard.data.subscriptions[0].plan_id, "premium");
  const subscriptionId = adminDashboard.data.subscriptions[0].id;

  const entitled = await request("/api/movies/echo-of-mountains/watch", { cookie: memberCookie });
  assert.equal(entitled.response.status, 503);
  assert.match(entitled.data.error, /дамжуулах эх сурвалж/);

  const cancelled = await request(`/api/admin/subscriptions/${subscriptionId}`, {
    method: "PATCH",
    cookie: adminCookie,
    csrf: adminCsrf,
    body: JSON.stringify({ status: "cancelled", note: "Хэрэглэгчийн хүсэлтээр цуцлав" })
  });
  assert.equal(cancelled.response.status, 200);
  const afterCancellation = await request("/api/dashboard", { cookie: memberCookie });
  assert.equal(afterCancellation.data.user.subscription.planId, "free");
  const blockedAgain = await request("/api/movies/echo-of-mountains/watch", { cookie: memberCookie });
  assert.equal(blockedAgain.response.status, 403);

  const repeated = await request(`/api/admin/payments/${paymentId}`, {
    method: "PATCH",
    cookie: adminCookie,
    csrf: adminCsrf,
    body: JSON.stringify({ status: "successful", gatewayReference: "BANK-2025-0001", note: "Давтан баталгаажуулалт" })
  });
  assert.equal(repeated.response.status, 409);
});

test("static Mongolian pricing page is served with browser security headers", async () => {
  const { response, text } = await request("/");
  assert.equal(response.status, 200);
  assert.match(text, /Гишүүнчлэл/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
});

test("production startup requires an admin bootstrap when the database is empty", async () => {
  const productionDirectory = await mkdtemp(join(tmpdir(), "mongolcinema-production-test-"));
  try {
    await assert.rejects(
      createApplication({ dataDirectory: productionDirectory, production: true }),
      /ADMIN_EMAIL болон ADMIN_PASSWORD/
    );
  } finally {
    await rm(productionDirectory, { recursive: true, force: true });
  }
});

test("Vercel function handler serves API requests without starting a second server", async () => {
  assert.equal(typeof (await import("../api/index.mjs")).default, "function");
  assert.deepEqual(vercelConfig.builds.map(({ src }) => src), ["api/index.mjs", "public/**"]);
  assert.equal(vercelConfig.routes[0].dest, "/api/index.mjs");
  const functionDirectory = await mkdtemp(join(tmpdir(), "mongolcinema-function-test-"));
  const handler = createVercelHandler({ dataDirectory: functionDirectory });
  const functionServer = createServer(handler);
  try {
    await new Promise((resolve) => functionServer.listen(0, "127.0.0.1", resolve));
    const response = await fetch(`http://127.0.0.1:${functionServer.address().port}/api/plans`);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.plans.map(({ id }) => id), ["free", "premium", "vip"]);
  } finally {
    await new Promise((resolve) => functionServer.close(resolve));
    await handler.close();
    await rm(functionDirectory, { recursive: true, force: true });
  }
});

test("Vercel reports missing production admin setup as a configuration response", async () => {
  const functionDirectory = await mkdtemp(join(tmpdir(), "mongolcinema-function-config-test-"));
  const handler = createVercelHandler({ dataDirectory: functionDirectory, production: true });
  const functionServer = createServer(handler);
  try {
    await new Promise((resolve) => functionServer.listen(0, "127.0.0.1", resolve));
    const response = await fetch(`http://127.0.0.1:${functionServer.address().port}/api/plans`);
    const data = await response.json();
    assert.equal(response.status, 503);
    assert.match(data.error, /ADMIN_EMAIL болон ADMIN_PASSWORD/);
  } finally {
    await new Promise((resolve) => functionServer.close(resolve));
    await rm(functionDirectory, { recursive: true, force: true });
  }
});
