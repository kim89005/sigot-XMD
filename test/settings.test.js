import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SettingsStore, validateSettingsUpdate } from "../src/settings.js";

test("validates configurable bot settings", () => {
  assert.deepEqual(validateSettingsUpdate({ prefix: "!", autoRead: true }), {
    prefix: "!",
    autoRead: true
  });
  assert.deepEqual(validateSettingsUpdate({
    antiLinkEnabled: true,
    autoReplies: [{ trigger: "hello", response: "Hi there!" }],
    statusReaction: "👋"
  }), {
    antiLinkEnabled: true,
    autoReplies: [{ trigger: "hello", response: "Hi there!" }],
    statusReaction: "👋"
  });
  assert.throws(() => validateSettingsUpdate({ mode: "invalid" }), /Invalid value/);
  assert.throws(() => validateSettingsUpdate({ apiKey: "secret" }), /Invalid value/);
  assert.throws(() => validateSettingsUpdate({ autoReplies: [{ trigger: "hello", response: 1 }] }), /Invalid value/);
  assert.throws(() => validateSettingsUpdate({ statusReaction: "not-an-emoji" }), /Invalid value/);
});

test("persists settings updates without replacing defaults", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "sigot-settings-"));
  try {
    const store = new SettingsStore(path.join(directory, "settings.json"), { info() {} });
    await store.load();
    await Promise.all([store.update({ prefix: "!" }), store.update({ autoRead: true })]);
    const updated = store.get();
    assert.equal(updated.prefix, "!");
    assert.equal(updated.mode, "public");
    assert.equal(updated.autoRead, true);
    assert.deepEqual(JSON.parse(await readFile(path.join(directory, "settings.json"), "utf8")), updated);
    const restored = new SettingsStore(path.join(directory, "settings.json"), { info() {} });
    assert.deepEqual(await restored.load(), updated);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
