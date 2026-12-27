import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import config from "../config.js";

const settingValidators = {
  botName: (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 40,
  ownerName: (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 40,
  prefix: (value) => typeof value === "string" && /^[^\s]{1,5}$/.test(value),
  mode: (value) => value === "public" || value === "private",
  autoRead: (value) => typeof value === "boolean",
  autoTyping: (value) => typeof value === "boolean",
  aiEnabled: (value) => typeof value === "boolean",
  welcomeEnabled: (value) => typeof value === "boolean",
  goodbyeEnabled: (value) => typeof value === "boolean",
  antiLinkEnabled: (value) => typeof value === "boolean",
  statusAutoView: (value) => typeof value === "boolean",
  statusReaction: (value) => value === "" || isSingleEmoji(value),
  welcomeMessage: (value) => typeof value === "string" && value.length > 0 && value.length <= 500,
  goodbyeMessage: (value) => typeof value === "string" && value.length > 0 && value.length <= 500,
  autoReplies: (value) => Array.isArray(value)
    && value.length <= 50
    && value.every((item) => item
      && typeof item === "object"
      && !Array.isArray(item)
      && typeof item.trigger === "string"
      && item.trigger.trim().length > 0
      && item.trigger.length <= 100
      && typeof item.response === "string"
      && item.response.trim().length > 0
      && item.response.length <= 1000)
};

export function isSingleEmoji(value) {
  if (typeof value !== "string" || [...value].length > 16) return false;
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)];
  return graphemes.length === 1 && /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(value);
}

export function validateSettingsUpdate(updates) {
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
    throw Object.assign(new TypeError("Settings must be a JSON object."), { statusCode: 400 });
  }

  const keys = Object.keys(updates);
  if (keys.length === 0) {
    throw Object.assign(new TypeError("Provide at least one setting to update."), { statusCode: 400 });
  }

  for (const [key, value] of Object.entries(updates)) {
    const validate = settingValidators[key];
    if (!validate || !validate(value)) {
      throw Object.assign(new TypeError(`Invalid value for setting "${key}".`), { statusCode: 400 });
    }
  }

  return updates;
}

export class SettingsStore {
  constructor(filePath, logger) {
    this.filePath = path.resolve(filePath);
    this.logger = logger;
    this.settings = { ...config };
    this.updateQueue = Promise.resolve();
  }

  async load() {
    try {
      const contents = await readFile(this.filePath, "utf8");
      const saved = JSON.parse(contents);
      const savedSettings = { ...saved };
      delete savedSettings.version;
      this.settings = { ...config, ...validateSettingsUpdate(savedSettings) };
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw new Error(`Unable to load settings from ${this.filePath}: ${error.message}`, { cause: error });
      }
    }

    return this.get();
  }

  get() {
    return { ...this.settings };
  }

  update(updates) {
    const validated = validateSettingsUpdate(updates);
    const operation = this.updateQueue.then(async () => {
      const nextSettings = { ...this.settings, ...validated };
      const directory = path.dirname(this.filePath);
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;

      await mkdir(directory, { recursive: true, mode: 0o700 });
      await chmod(directory, 0o700);
      await writeFile(temporaryPath, `${JSON.stringify(nextSettings, null, 2)}\n`, { mode: 0o600 });
      await chmod(temporaryPath, 0o600);
      await rename(temporaryPath, this.filePath);
      this.settings = nextSettings;
      this.logger.info({ filePath: this.filePath }, "Bot settings updated");
      return this.get();
    });
    this.updateQueue = operation.then(
      () => undefined,
      (error) => this.logger.error({ err: error }, "Settings update failed")
    );
    return operation;
  }
}
