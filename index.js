import "dotenv/config";
import http from "node:http";
import path from "node:path";
import pino from "pino";
import { WhatsAppBot } from "./src/bot.js";
import { createApp } from "./src/server.js";
import { SettingsStore } from "./src/settings.js";

process.umask(0o077);

const logger = pino({ level: process.env.LOG_LEVEL || "info" });
const apiKey = process.env.BOT_API_KEY || process.env.API_KEY;
if (!apiKey || apiKey.length < 32) {
  throw new Error("Set BOT_API_KEY (or API_KEY) to a secret of at least 32 characters.");
}

const ownerNumbers = new Set(
  (process.env.OWNER_NUMBER || "")
    .split(",")
    .map((number) => number.trim().replace(/^\+/, ""))
    .filter(Boolean)
);
if (ownerNumbers.size === 0 || [...ownerNumbers].some((number) => !/^[1-9]\d{7,14}$/.test(number))) {
  throw new Error("Set OWNER_NUMBER to one or more international phone numbers in E.164 format.");
}

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer from 1 to 65535.");
}

const settingsFile = path.resolve(process.env.SETTINGS_FILE || "./data/settings.json");
const sessionDir = path.resolve(process.env.SESSION_DIR || "./auth_info");
if (settingsFile === sessionDir || settingsFile.startsWith(`${sessionDir}${path.sep}`)) {
  throw new Error("SETTINGS_FILE cannot be stored inside SESSION_DIR.");
}

const settingsStore = new SettingsStore(settingsFile, logger);
await settingsStore.load();

const bot = new WhatsAppBot({
  sessionDir,
  getSettings: () => settingsStore.get(),
  ownerNumbers,
  logger
});
bot.setSettingsStore(settingsStore);

const app = createApp({ apiKey, bot, settingsStore, logger });
const server = http.createServer(app);
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, "0.0.0.0", () => {
    server.removeListener("error", reject);
    logger.info({ port }, "SIGOT-XMD HTTP API listening");
    resolve();
  });
});

try {
  await bot.start();
} catch (error) {
  logger.error({ err: error }, "Initial WhatsApp connection failed");
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down SIGOT-XMD");
  await bot.stop();
  await new Promise((resolve) => server.close(resolve));
}

process.once("SIGINT", () => void shutdown("SIGINT").then(() => process.exit(0)));
process.once("SIGTERM", () => void shutdown("SIGTERM").then(() => process.exit(0)));
