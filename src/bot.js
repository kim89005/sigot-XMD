import { mkdir, chmod, readdir, unlink, lstat } from "node:fs/promises";
import path from "node:path";
import { homedir, tmpdir } from "node:os";
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState
} from "@whiskeysockets/baileys";
import pino from "pino";

function messageText(message) {
  let content = message;
  while (content) {
    if (content.conversation) return content.conversation;
    if (content.extendedTextMessage?.text) return content.extendedTextMessage.text;
    const wrapped = content.ephemeralMessage?.message
      ?? content.viewOnceMessage?.message
      ?? content.viewOnceMessageV2?.message;
    if (!wrapped) return "";
    content = wrapped;
  }
  return "";
}

function phoneNumberFromJid(jid = "") {
  return jid.split("@")[0].split(":")[0].replace(/\D/g, "");
}

function isBaileysAuthFile(name) {
  return name === "creds.json"
    || /^(?:pre-key|session|sender-key|app-state-sync-key|app-state-sync-version|sender-key-memory|lid-mapping|device-list|tctoken)-.+\.json$/.test(name);
}

export class WhatsAppBot {
  constructor({ sessionDir, getSettings, ownerNumbers, logger }) {
    this.sessionDir = path.resolve(sessionDir);
    const workingDirectory = path.resolve(process.cwd());
    const protectedDirectories = new Set([
      path.parse(this.sessionDir).root,
      workingDirectory,
      homedir(),
      tmpdir(),
      "/etc",
      "/usr",
      "/var",
      "/opt",
      "/run",
      "/dev",
      "/proc",
      "/sys"
    ].map((directory) => path.resolve(directory)));
    if (
      protectedDirectories.has(this.sessionDir)
      || [...protectedDirectories].some((directory) => directory.startsWith(`${this.sessionDir}${path.sep}`))
      || workingDirectory.startsWith(`${this.sessionDir}${path.sep}`)
    ) {
      throw new Error("SESSION_DIR must be a dedicated directory, not a filesystem root or application directory.");
    }
    this.getSettings = getSettings;
    this.ownerNumbers = ownerNumbers;
    this.logger = logger;
    this.socket = null;
    this.connection = "disconnected";
    this.registered = false;
    this.desired = false;
    this.connectPromise = null;
    this.pairingPromise = null;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.startedAt = null;
  }

  status() {
    return {
      connection: this.connection,
      connected: this.connection === "open",
      registered: this.registered,
      reconnectAttempts: this.reconnectAttempts,
      startedAt: this.startedAt
    };
  }

  async start() {
    this.desired = true;
    this.startedAt ??= new Date().toISOString();
    await this.connect();
  }

  async connect() {
    if (!this.desired) return null;
    if (this.socket) return this.socket;
    if (this.connectPromise) return this.connectPromise;

    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.connectPromise = this.createSocket();
    try {
      return await this.connectPromise;
    } catch (error) {
      if (this.desired) this.scheduleReconnect();
      throw error;
    } finally {
      this.connectPromise = null;
    }
  }

  async createSocket() {
    await mkdir(this.sessionDir, { recursive: true, mode: 0o700 });
    const directoryInfo = await lstat(this.sessionDir);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
      throw new Error("SESSION_DIR must be a real directory, not a file or symbolic link.");
    }
    await chmod(this.sessionDir, 0o700);

    const { state, saveCreds } = await useMultiFileAuthState(this.sessionDir);
    await this.secureSessionFiles();
    if (!this.desired) return null;
    this.registered = state.creds.registered;
    this.connection = "connecting";
    const socket = makeWASocket({
      auth: state,
      logger: pino({ level: "silent" }),
      printQRInTerminal: false,
      browser: ["SIGOT-XMD", "Chrome", "1.0.0"],
      markOnlineOnConnect: false,
      syncFullHistory: false
    });
    this.socket = socket;

    socket.ev.on("creds.update", async () => {
      try {
        await saveCreds();
        await this.secureSessionFiles();
        this.registered = state.creds.registered;
      } catch (error) {
        this.logger.error({ err: error }, "Failed to persist WhatsApp credentials");
      }
    });
    socket.ev.on("connection.update", (update) => {
      void this.handleConnectionUpdate(socket, update);
    });
    socket.ev.on("messages.upsert", ({ messages }) => {
      for (const message of messages) {
        void this.handleMessage(socket, message).catch((error) => {
          this.logger.error({ err: error }, "Failed to handle WhatsApp message");
        });
      }
    });

    this.logger.info({ registered: this.registered }, "WhatsApp socket created");
    return socket;
  }

  async secureSessionFiles() {
    await chmod(this.sessionDir, 0o700);
    for (const entry of await readdir(this.sessionDir, { withFileTypes: true })) {
      if (entry.isFile()) await chmod(path.join(this.sessionDir, entry.name), 0o600);
    }
  }

  async handleConnectionUpdate(socket, { connection, lastDisconnect }) {
    if (socket !== this.socket) return;
    if (connection === "open") {
      this.connection = "open";
      this.reconnectAttempts = 0;
      this.logger.info("WhatsApp connected");
      return;
    }

    if (connection !== "close") return;
    const statusCode = lastDisconnect?.error?.output?.statusCode;
    const loggedOut = statusCode === DisconnectReason.loggedOut;
    this.socket = null;
    this.connection = loggedOut ? "logged_out" : "disconnected";
    this.logger.warn({ statusCode, loggedOut }, "WhatsApp connection closed");
    if (this.desired && !loggedOut) this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.reconnectTimer || !this.desired) return;
    this.reconnectAttempts += 1;
    const delay = Math.min(1000 * (2 ** Math.min(this.reconnectAttempts - 1, 5)), 30_000);
    this.connection = "reconnecting";
    this.logger.info({ attempt: this.reconnectAttempts, delay }, "Scheduling WhatsApp reconnect");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((error) => {
        this.logger.error({ err: error }, "WhatsApp reconnect attempt failed");
        this.scheduleReconnect();
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  async requestPairingCode(phoneNumber) {
    this.desired = true;
    this.startedAt ??= new Date().toISOString();
    const socket = await this.connect();
    if (this.registered) {
      const error = new Error("This WhatsApp session is already registered.");
      error.statusCode = 409;
      throw error;
    }
    if (this.pairingPromise) {
      const error = new Error("A pairing-code request is already in progress.");
      error.statusCode = 409;
      throw error;
    }

    this.pairingPromise = socket.requestPairingCode(phoneNumber);
    try {
      return await this.pairingPromise;
    } finally {
      this.pairingPromise = null;
    }
  }

  async disconnect() {
    this.desired = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.connection = "disconnected";

    try {
      if (socket && this.registered) await socket.logout();
      else socket?.end(new Error("SIGOT-XMD disconnected by API request"));
      await this.clearSessionFiles();
      this.registered = false;
      this.logger.info("WhatsApp session disconnected and removed");
    } catch (error) {
      this.logger.error({ err: error }, "Failed to disconnect WhatsApp session");
      throw error;
    }
  }

  async clearSessionFiles() {
    for (const entry of await readdir(this.sessionDir, { withFileTypes: true })) {
      if (entry.isFile() && isBaileysAuthFile(entry.name)) {
        await unlink(path.join(this.sessionDir, entry.name));
      }
    }
  }

  async stop() {
    this.desired = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.connection = "disconnected";
    socket?.end(new Error("SIGOT-XMD is shutting down"));
  }

  async handleMessage(socket, message) {
    if (socket !== this.socket || !message.message || message.key.fromMe) return;
    const settings = this.getSettings();
    const jid = message.key.remoteJid;
    const sender = message.key.participant ?? jid;
    const owner = this.ownerNumbers.has(phoneNumberFromJid(sender));
    if (settings.mode === "private" && !owner) return;

    const text = messageText(message.message).trim();
    if (!text.startsWith(settings.prefix)) return;
    const [command = "", ...args] = text.slice(settings.prefix.length).trim().split(/\s+/);
    const name = command.toLowerCase();
    const send = async (response) => {
      if (settings.autoTyping) await socket.sendPresenceUpdate("composing", jid);
      await socket.sendMessage(jid, { text: response }, { quoted: message });
    };

    if (settings.autoRead) await socket.readMessages([message.key]);

    if (name === "ping") {
      await send("Pong!");
    } else if (name === "help" || name === "menu") {
      await send(`${settings.botName} commands:\n${settings.prefix}ping\n${settings.prefix}help\nOwner: ${settings.prefix}settings\nOwner: ${settings.prefix}set <name> <value>`);
    } else if (name === "settings" && owner) {
      await send(JSON.stringify(settings, null, 2));
    } else if (name === "set" && owner) {
      const [key, ...valueParts] = args;
      const value = valueParts.join(" ");
      if (!key || !value) {
        await send(`Usage: ${settings.prefix}set <setting> <value>`);
        return;
      }
      const booleanSettings = new Set(["autoRead", "autoTyping", "aiEnabled"]);
      const updates = booleanSettings.has(key)
        ? { [key]: value.toLowerCase() === "true" ? true : value.toLowerCase() === "false" ? false : value }
        : { [key]: value };
      const updated = await this.updateSettings(updates);
      await send(`Updated ${key} to ${updated[key]}.`);
    } else if (["settings", "set"].includes(name) && !owner) {
      await send("That command is restricted to the bot owner.");
    }
  }

  updateSettings(updates) {
    return this.settingsStore.update(updates);
  }

  setSettingsStore(settingsStore) {
    this.settingsStore = settingsStore;
  }
}
