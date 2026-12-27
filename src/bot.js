import { mkdir, chmod, readdir, unlink, lstat } from "node:fs/promises";
import path from "node:path";
import { homedir, tmpdir } from "node:os";
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState
} from "@whiskeysockets/baileys";
import pino from "pino";
import { isSingleEmoji } from "./settings.js";

function messageText(message) {
  let content = unwrapMessage(message);
  while (content) {
    if (content.conversation) return content.conversation;
    if (content.extendedTextMessage?.text) return content.extendedTextMessage.text;
    return content.imageMessage?.caption
      ?? content.videoMessage?.caption
      ?? content.documentMessage?.caption
      ?? content.documentWithCaptionMessage?.message?.documentMessage?.caption
      ?? content.buttonsResponseMessage?.selectedButtonId
      ?? content.listResponseMessage?.singleSelectReply?.selectedRowId
      ?? "";
  }
  return "";
}

function unwrapMessage(message) {
  let content = message;
  while (content) {
    const wrapped = content.ephemeralMessage?.message
      ?? content.viewOnceMessage?.message
      ?? content.viewOnceMessageV2?.message
      ?? content.documentWithCaptionMessage?.message;
    if (!wrapped) return content;
    content = wrapped;
  }
  return {};
}

function messageContext(message) {
  const content = unwrapMessage(message);
  return content.extendedTextMessage?.contextInfo
    ?? content.imageMessage?.contextInfo
    ?? content.videoMessage?.contextInfo
    ?? {};
}

function phoneNumberFromJid(jid = "") {
  return jid.split("@")[0].split(":")[0].replace(/\D/g, "");
}

function isAdmin(participant) {
  return participant?.admin === "admin" || participant?.admin === "superadmin";
}

function isGroupJid(jid = "") {
  return jid.endsWith("@g.us");
}

function formatRuntime(seconds) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainingSeconds = Math.floor(seconds % 60);
  return `${days}d ${hours}h ${minutes}m ${remainingSeconds}s`;
}

function isBaileysAuthFile(name) {
  return name === "creds.json"
    || /^(?:pre-key|session|sender-key|app-state-sync-key|app-state-sync-version|sender-key-memory|lid-mapping|device-list|tctoken)-.+\.json$/.test(name);
}

export class WhatsAppBot {
  constructor({ sessionDir, getSettings, ownerNumbers, logger, ai = {} }) {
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
    this.ai = ai;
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
    const startedAt = this.startedAt ? Date.parse(this.startedAt) : null;
    return {
      connection: this.connection,
      connected: this.connection === "open",
      registered: this.registered,
      reconnecting: this.connection === "reconnecting",
      reconnectAttempts: this.reconnectAttempts,
      startedAt: this.startedAt,
      uptimeSeconds: startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0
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
    socket.ev.on("group-participants.update", (update) => {
      void this.handleGroupParticipantsUpdate(socket, update).catch((error) => {
        this.logger.error({ err: error }, "Failed to handle group membership update");
      });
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
    if (socket !== this.socket || !message.message) return;
    const settings = this.getSettings();
    const jid = message.key.remoteJid;
    if (jid === "status@broadcast") {
      if (!message.key.fromMe && (settings.statusAutoView || settings.statusReaction)) {
        if (settings.statusAutoView) await socket.readMessages([message.key]);
        if (settings.statusReaction) {
          await socket.sendMessage(jid, {
            react: { text: settings.statusReaction, key: message.key }
          });
        }
      }
      return;
    }
    if (message.key.fromMe) return;

    const sender = message.key.participant ?? message.key.participantAlt ?? jid;
    const owner = [
      message.key.participant,
      message.key.participantAlt,
      message.key.remoteJid,
      message.key.remoteJidAlt
    ].some((senderJid) => senderJid && this.ownerNumbers.has(phoneNumberFromJid(senderJid)));
    if (settings.autoRead) await socket.readMessages([message.key]);
    if (settings.mode === "private" && !owner) return;

    const text = messageText(message.message).trim();
    const send = async (response, options = {}) => {
      if (settings.autoTyping) await socket.sendPresenceUpdate("composing", jid);
      await socket.sendMessage(jid, { text: response, ...options }, { quoted: message });
    };

    if (
      settings.antiLinkEnabled
      && isGroupJid(jid)
      && !owner
      && /(?:https?:\/\/|www\.|chat\.whatsapp\.com\/)\S+/i.test(text)
    ) {
      const metadata = await socket.groupMetadata(jid);
      const senderParticipant = metadata.participants.find((participant) => (
        participant.id === sender
        || phoneNumberFromJid(participant.id) === phoneNumberFromJid(sender)
      ));
      const selfIds = [socket.user?.id, socket.user?.lid].filter(Boolean);
      const botParticipant = metadata.participants.find((participant) => selfIds.some((selfId) => (
        participant.id === selfId
        || phoneNumberFromJid(participant.id) === phoneNumberFromJid(selfId)
      )));
      if (!isAdmin(senderParticipant)) {
        if (isAdmin(botParticipant)) {
          await socket.sendMessage(jid, { delete: message.key });
          await send(
            `Links are not allowed in this group, @${phoneNumberFromJid(sender)}.`,
            { mentions: [sender] }
          );
        } else {
          this.logger.warn({ group: jid }, "Anti-link is enabled but the bot is not a group admin");
        }
        return;
      }
    }

    if (text.startsWith(settings.prefix)) {
      const [name = "", ...args] = text.slice(settings.prefix.length).trim().split(/\s+/);
      await this.handleCommand(socket, message, name.toLowerCase(), args, owner, send);
      return;
    }

    if (!text) return;
    const matchingReply = settings.autoReplies.find(({ trigger }) => (
      text.toLowerCase().includes(trigger.toLowerCase())
    ));
    if (matchingReply) {
      await send(matchingReply.response);
      return;
    }

    if (settings.aiEnabled) {
      if (!this.ai.apiKey) {
        if (owner) await send("AI is enabled but AI_API_KEY is not configured.");
        return;
      }
      try {
        const response = await this.generateAiResponse(text);
        if (response) await send(response);
      } catch (error) {
        this.logger.error({ err: error }, "AI response generation failed");
        await send("The AI service is unavailable right now.");
      }
    }
  }

  async handleCommand(socket, message, name, args, owner, send) {
    const settings = this.getSettings();
    const ownerCommands = new Set([
      "settings", "set", "kick", "promote", "demote", "tagall",
      "antilink", "welcome", "goodbye", "status", "ai", "autoreply"
    ]);
    if (ownerCommands.has(name) && !owner) {
      await send("That command is restricted to the bot owner.");
      return;
    }

    switch (name) {
      case "menu":
      case "help":
        await send(
          `${settings.botName} commands:\n`
          + `${settings.prefix}menu, ${settings.prefix}help\n`
          + `${settings.prefix}alive, ${settings.prefix}ping\n`
          + `${settings.prefix}owner, ${settings.prefix}info, ${settings.prefix}runtime\n`
          + `${settings.prefix}react <emoji> (reply to a message)\n`
          + `Owner: ${settings.prefix}settings, ${settings.prefix}set <name> <value>\n`
          + `Owner: ${settings.prefix}kick, promote, demote, tagall, antilink, welcome, goodbye, status, ai, autoreply`
        );
        return;
      case "alive":
        await send(`${settings.botName} is alive. WhatsApp: ${this.connection}. Runtime: ${formatRuntime(process.uptime())}.`);
        return;
      case "ping":
        await send("Pong!");
        return;
      case "owner":
        await send(`Bot owner: ${settings.ownerName}.`);
        return;
      case "info":
        await send(`${settings.botName} v${settings.version} | prefix: ${settings.prefix} | mode: ${settings.mode}`);
        return;
      case "runtime":
        await send(`Runtime: ${formatRuntime(process.uptime())}.`);
        return;
      case "settings":
        await send(JSON.stringify(settings, null, 2));
        return;
      case "set": {
        const [key, ...valueParts] = args;
        const value = valueParts.join(" ");
        if (!key || !value) {
          await send(`Usage: ${settings.prefix}set <setting> <value>`);
          return;
        }
        const booleanSettings = new Set([
          "autoRead", "autoTyping", "aiEnabled", "welcomeEnabled",
          "goodbyeEnabled", "antiLinkEnabled", "statusAutoView"
        ]);
        const updates = booleanSettings.has(key)
          ? { [key]: value.toLowerCase() === "true" ? true : value.toLowerCase() === "false" ? false : value }
          : { [key]: value };
        let updated;
        try {
          updated = await this.updateSettings(updates);
        } catch (error) {
          if (error.statusCode === 400) {
            await send(error.message);
            return;
          }
          throw error;
        }
        await send(`Updated ${key} to ${updated[key]}.`);
        return;
      }
      case "react":
        await this.reactToQuotedMessage(socket, message, args.join(" "), send);
        return;
      case "kick":
      case "promote":
      case "demote":
      case "tagall":
        await this.handleGroupCommand(socket, message, name, args, send);
        return;
      case "antilink":
      case "welcome":
      case "goodbye": {
        const key = { antilink: "antiLinkEnabled", welcome: "welcomeEnabled", goodbye: "goodbyeEnabled" }[name];
        const enabled = args[0]?.toLowerCase();
        if (enabled !== "on" && enabled !== "off") {
          await send(`Usage: ${settings.prefix}${name} <on|off>`);
          return;
        }
        await this.updateSettings({ [key]: enabled === "on" });
        await send(`${name} is ${enabled === "on" ? "enabled" : "disabled"}.`);
        return;
      }
      case "status":
        await this.configureStatus(args, send);
        return;
      case "ai":
        await this.configureAi(args, send);
        return;
      case "autoreply":
        await this.configureAutoReplies(args, send);
        return;
    }
  }

  async handleGroupParticipantsUpdate(socket, { id, participants, action }) {
    const settings = this.getSettings();
    const isJoining = action === "add" && settings.welcomeEnabled;
    const isLeaving = action === "remove" && settings.goodbyeEnabled;
    if (!id || !isGroupJid(id) || (!isJoining && !isLeaving)) return;

    const metadata = await socket.groupMetadata(id);
    for (const participant of participants ?? []) {
      const number = phoneNumberFromJid(participant);
      const mention = `@${number || participant.split("@")[0]}`;
      const template = isJoining ? settings.welcomeMessage : settings.goodbyeMessage;
      const text = template
        .replaceAll("@user", mention)
        .replaceAll("{group}", metadata.subject || "the group");
      await socket.sendMessage(id, { text, mentions: [participant] });
    }
  }

  async handleGroupCommand(socket, message, name, args, send) {
    const jid = message.key.remoteJid;
    if (!isGroupJid(jid)) {
      await send("This command can only be used in a group.");
      return;
    }
    const group = await socket.groupMetadata(jid);
    if (name === "tagall") {
      const members = group.participants.slice(0, 100).map(({ id }) => id);
      const mentions = members.map((member) => `@${phoneNumberFromJid(member) || member.split("@")[0]}`);
      const note = args.join(" ").trim();
      await socket.sendMessage(jid, {
        text: `${note ? `${note}\n` : ""}${mentions.join(" ")}`,
        mentions: members
      }, { quoted: message });
      return;
    }

    const selfIds = [socket.user?.id, socket.user?.lid].filter(Boolean);
    const bot = group.participants.find((participant) => selfIds.some((selfId) => (
      participant.id === selfId
      || phoneNumberFromJid(participant.id) === phoneNumberFromJid(selfId)
    )));
    if (!isAdmin(bot)) {
      await send("The bot must be a group admin to manage participants.");
      return;
    }
    const targets = messageContext(message).mentionedJid ?? [];
    if (targets.length === 0) {
      await send(`Mention a member to ${name} them.`);
      return;
    }
    const action = { kick: "remove", promote: "promote", demote: "demote" }[name];
    await socket.groupParticipantsUpdate(jid, targets, action);
    await send(`Group members ${action}d.`);
  }

  async reactToQuotedMessage(socket, message, emoji, send) {
    if (!isSingleEmoji(emoji)) {
      await send("Usage: reply to a message with .react <emoji>.");
      return;
    }
    const context = messageContext(message);
    if (!context.stanzaId) {
      await send("Reply to the message you want to react to.");
      return;
    }
    await socket.sendMessage(message.key.remoteJid, {
      react: {
        text: emoji,
        key: {
          remoteJid: message.key.remoteJid,
          id: context.stanzaId,
          participant: context.participant,
          fromMe: context.participant === socket.user?.id
        }
      }
    });
  }

  async configureStatus(args, send) {
    const [action, value] = args;
    if (action === "react") {
      const reaction = value === "off" ? "" : value ?? "";
      if (reaction && !isSingleEmoji(reaction)) {
        await send("Use one emoji or `status react off`.");
        return;
      }
      await this.updateSettings({ statusReaction: reaction });
      await send(reaction ? `Status reaction set to ${reaction}.` : "Status reactions are disabled.");
      return;
    }
    if (action !== "on" && action !== "off") {
      await send("Usage: .status <on|off> or .status react <emoji|off>");
      return;
    }
    await this.updateSettings({ statusAutoView: action === "on" });
    await send(`Automatic status viewing is ${action === "on" ? "enabled" : "disabled"}.`);
  }

  async configureAi(args, send) {
    const action = args[0]?.toLowerCase();
    if (action !== "on" && action !== "off") {
      await send("Usage: .ai <on|off>");
      return;
    }
    if (action === "on" && !this.ai.apiKey) {
      await send("Configure AI_API_KEY before enabling AI replies.");
      return;
    }
    await this.updateSettings({ aiEnabled: action === "on" });
    await send(`AI replies are ${action === "on" ? "enabled" : "disabled"}.`);
  }

  async configureAutoReplies(args, send) {
    const input = args.join(" ");
    const [action, ...rest] = input.split(/\s+/);
    const settings = this.getSettings();
    if (action === "list") {
      const list = settings.autoReplies.map(({ trigger }) => `- ${trigger}`).join("\n");
      await send(list ? `Auto-reply triggers:\n${list}` : "No auto-replies are configured.");
      return;
    }
    if (action === "clear") {
      if (!await this.saveAutoReplies([], send)) return;
      await send("All auto-replies were removed.");
      return;
    }
    if (action === "remove") {
      const trigger = rest.join(" ").toLowerCase();
      const autoReplies = settings.autoReplies.filter((item) => item.trigger.toLowerCase() !== trigger);
      if (autoReplies.length === settings.autoReplies.length) {
        await send("No matching auto-reply trigger was found.");
        return;
      }
      if (!await this.saveAutoReplies(autoReplies, send)) return;
      await send("Auto-reply removed.");
      return;
    }
    if (action === "add") {
      const rule = rest.join(" ");
      const separator = rule.indexOf("|");
      if (separator < 1) {
        await send("Usage: .autoreply add <trigger> | <response>");
        return;
      }
      const trigger = rule.slice(0, separator).trim();
      const response = rule.slice(separator + 1).trim();
      if (!await this.saveAutoReplies([...settings.autoReplies, { trigger, response }], send)) return;
      await send(`Auto-reply added for “${trigger}”.`);
      return;
    }
    await send("Usage: .autoreply <list|add|remove|clear>");
  }

  async saveAutoReplies(autoReplies, send) {
    try {
      await this.updateSettings({ autoReplies });
      return true;
    } catch (error) {
      if (error.statusCode !== 400) throw error;
      await send(error.message);
      return false;
    }
  }

  async generateAiResponse(text) {
    const response = await fetch(this.ai.apiUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.ai.apiKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: this.ai.model,
        messages: [
          { role: "system", content: `You are ${this.getSettings().botName}, a concise WhatsApp assistant.` },
          { role: "user", content: text.slice(0, 4000) }
        ]
      }),
      signal: AbortSignal.timeout(20_000)
    });
    if (!response.ok) throw new Error(`AI provider returned HTTP ${response.status}.`);
    const result = await response.json();
    const answer = result.choices?.[0]?.message?.content;
    if (typeof answer !== "string" || !answer.trim()) {
      throw new Error("AI provider returned no message content.");
    }
    return answer.trim().slice(0, 4000);
  }

  updateSettings(updates) {
    return this.settingsStore.update(updates);
  }

  setSettingsStore(settingsStore) {
    this.settingsStore = settingsStore;
  }
}
