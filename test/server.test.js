import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { createApp } from "../src/server.js";

async function withServer(run) {
  const logger = { info() {}, error() {} };
  const bot = {
    status: () => ({ connection: "disconnected", registered: false })
  };
  const settingsStore = {
    get: () => ({ prefix: "." }),
    async update(settings) {
      return { ...this.get(), ...settings };
    }
  };
  const server = http.createServer(createApp({
    apiKey: "a".repeat(32),
    bot,
    settingsStore,
    logger
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("health is public while private API endpoints require an API key", async () => {
  await withServer(async (baseUrl) => {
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
  });
});
