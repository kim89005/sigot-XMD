import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { createApp } from "../src/server.js";

async function withServer(run, options = {}) {
  const logger = { info() {}, error() {} };
  let pairingRequests = 0;
  let currentSettings = { prefix: "." };
  const bot = {
    status: () => ({ connection: "disconnected", registered: false }),
    async requestPairingCode() {
      pairingRequests += 1;
      throw new Error("Pairing should not be called for invalid numbers.");
    }
  };
  const settingsStore = {
    get: () => ({ ...currentSettings }),
    async update(settings) {
      currentSettings = { ...currentSettings, ...settings };
      return this.get();
    }
  };
  const server = http.createServer(createApp({
    apiKey: "a".repeat(32),
    bot,
    settingsStore,
    logger,
    ...options
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await run(`http://127.0.0.1:${server.address().port}`, () => pairingRequests);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("health is public while private API endpoints require an API key", async () => {
  await withServer(async (baseUrl) => {
    const dashboard = await fetch(`${baseUrl}/`);
    assert.equal(dashboard.status, 200);
    assert.match(dashboard.headers.get("content-type"), /text\/html/);
    assert.match(await dashboard.text(), /SIGOT-XMD Dashboard/);
    assert.match(dashboard.headers.get("content-security-policy"), /default-src 'self'/);

    const script = await fetch(`${baseUrl}/dashboard.js`);
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type"), /javascript/);

    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok" });

    const unauthorized = await fetch(`${baseUrl}/api/status`);
    assert.equal(unauthorized.status, 401);
    assert.deepEqual(await unauthorized.json(), { error: "Unauthorized" });

    const unauthorizedMalformedBody = await fetch(`${baseUrl}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{"
    });
    assert.equal(unauthorizedMalformedBody.status, 401);

    const authorized = await fetch(`${baseUrl}/api/status`, {
      headers: { authorization: `Bearer ${"a".repeat(32)}` }
    });
    assert.equal(authorized.status, 200);
    assert.deepEqual(await authorized.json(), { connection: "disconnected", registered: false });

    const settings = await fetch(`${baseUrl}/api/settings`, {
      headers: { "x-api-key": "a".repeat(32) }
    });
    assert.equal(settings.status, 200);
    assert.deepEqual(await settings.json(), { prefix: "." });

    const updatedSettings = await fetch(`${baseUrl}/api/settings`, {
      method: "POST",
      headers: {
        "x-api-key": "a".repeat(32),
        "content-type": "application/json"
      },
      body: JSON.stringify({ prefix: "!" })
    });
    assert.equal(updatedSettings.status, 200);
    assert.deepEqual(await updatedSettings.json(), { prefix: "!" });
  });
});

test("pairing rejects invalid numbers before calling Baileys", async () => {
  await withServer(async (baseUrl, getPairingRequests) => {
    const response = await fetch(`${baseUrl}/api/pair`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${"a".repeat(32)}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ phoneNumber: "not-a-phone-number" })
    });
    assert.equal(response.status, 400);
    assert.equal(getPairingRequests(), 0);
  });
});

test("authenticated API requests are rate limited", async () => {
  await withServer(async (baseUrl) => {
    const headers = { authorization: `Bearer ${"a".repeat(32)}` };
    assert.equal((await fetch(`${baseUrl}/api/status`, { headers })).status, 200);
    const limited = await fetch(`${baseUrl}/api/status`, { headers });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
  }, { apiRateLimit: { max: 1, windowMs: 60_000 } });
});
