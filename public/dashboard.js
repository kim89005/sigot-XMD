const apiKeyStorageKey = "sigot-xmd-dashboard-api-key";
const state = {
  apiKey: sessionStorage.getItem(apiKeyStorageKey) || "",
  settings: null,
  refreshTimer: null
};

const elements = {
  loginView: document.querySelector("#login-view"),
  dashboardView: document.querySelector("#dashboard-view"),
  loginForm: document.querySelector("#login-form"),
  apiKey: document.querySelector("#api-key"),
  loginNotice: document.querySelector("#login-notice"),
  signOut: document.querySelector("#sign-out"),
  connectionDot: document.querySelector("#connection-dot"),
  connectionLabel: document.querySelector("#connection-label"),
  statusBadge: document.querySelector("#status-badge"),
  statusConnection: document.querySelector("#status-connection"),
  statusRegistered: document.querySelector("#status-registered"),
  statusUptime: document.querySelector("#status-uptime"),
  statusReconnects: document.querySelector("#status-reconnects"),
  statusHelp: document.querySelector("#status-help"),
  notice: document.querySelector("#notice"),
  refreshButton: document.querySelector("#refresh-button"),
  pairForm: document.querySelector("#pair-form"),
  phoneNumber: document.querySelector("#phone-number"),
  pairButton: document.querySelector("#pair-button"),
  pairingResult: document.querySelector("#pairing-result"),
  pairingCode: document.querySelector("#pairing-code"),
  disconnectButton: document.querySelector("#disconnect-button"),
  settingsForm: document.querySelector("#settings-form"),
  settingsState: document.querySelector("#settings-state"),
  autoRepliesList: document.querySelector("#auto-replies-list"),
  replyTrigger: document.querySelector("#reply-trigger"),
  replyResponse: document.querySelector("#reply-response"),
  addReply: document.querySelector("#add-reply"),
  saveSettings: document.querySelector("#save-settings")
};

function showNotice(message, isError = false) {
  elements.notice.textContent = message;
  elements.notice.classList.toggle("error", isError);
  elements.notice.classList.remove("hidden");
}

function clearNotice() {
  elements.notice.textContent = "";
  elements.notice.classList.add("hidden");
}

function showLoginNotice(message) {
  elements.loginNotice.textContent = message;
  elements.loginNotice.classList.add("error");
  elements.loginNotice.classList.remove("hidden");
}

function showDashboard(isAuthenticated) {
  elements.loginView.classList.toggle("hidden", isAuthenticated);
  elements.dashboardView.classList.toggle("hidden", !isAuthenticated);
  elements.signOut.classList.toggle("hidden", !isAuthenticated);
}

async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${state.apiKey}`);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");

  const response = await fetch(path, {
    ...options,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: "no-store"
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) throw new Error("The API key was rejected. Sign in again with the server's BOT_API_KEY.");
    throw new Error(result.error || `Request failed with HTTP ${response.status}.`);
  }
  return result;
}

function formatDuration(seconds) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function updateStatus(status) {
  const connection = status.connection || "unknown";
  const connected = status.connected === true || connection === "open";
  const waiting = ["connecting", "reconnecting"].includes(connection);
  elements.connectionDot.classList.toggle("online", connected);
  elements.connectionDot.classList.toggle("waiting", waiting);
  elements.connectionLabel.textContent = connected ? "WhatsApp connected" : connection;
  elements.statusConnection.textContent = connection.replaceAll("_", " ");
  elements.statusRegistered.textContent = status.registered ? "Yes" : "No";
  elements.statusUptime.textContent = formatDuration(status.uptimeSeconds || 0);
  elements.statusReconnects.textContent = String(status.reconnectAttempts ?? 0);
  elements.statusBadge.textContent = connected ? "Connected" : connection.replaceAll("_", " ");
  elements.statusBadge.className = `badge ${connected ? "badge-online" : waiting ? "badge-waiting" : "badge-offline"}`;
  elements.statusHelp.textContent = connected
    ? "WhatsApp is connected. Messages and bot commands can be handled."
    : status.registered
      ? "A WhatsApp session is saved. The bot is trying to reconnect."
      : "Pair a WhatsApp account to connect. Status refreshes automatically.";
}

async function refreshStatus() {
  try {
    const status = await apiRequest("/api/status");
    updateStatus(status);
  } catch (error) {
    showNotice(error.message, true);
    if (error.message.startsWith("The API key was rejected")) signOut();
  }
}

function renderAutoReplies(replies) {
  elements.autoRepliesList.replaceChildren();
  if (replies.length === 0) {
    const empty = document.createElement("p");
    empty.className = "fine-print";
    empty.textContent = "No automatic replies configured.";
    elements.autoRepliesList.append(empty);
    return;
  }
  replies.forEach((reply, index) => {
    const row = document.createElement("div");
    row.className = "reply-row";
    const description = document.createElement("span");
    const trigger = document.createElement("b");
    trigger.textContent = reply.trigger;
    description.append(trigger, document.createTextNode(` → ${reply.response}`));
    const remove = document.createElement("button");
    remove.className = "remove-reply";
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove reply for ${reply.trigger}`);
    remove.addEventListener("click", () => {
      state.settings.autoReplies.splice(index, 1);
      renderAutoReplies(state.settings.autoReplies);
      elements.settingsState.textContent = "Unsaved changes";
    });
    row.append(description, remove);
    elements.autoRepliesList.append(row);
  });
}

function loadSettings(settings) {
  state.settings = { ...settings, autoReplies: [...(settings.autoReplies || [])] };
  for (const name of ["botName", "ownerName", "prefix", "mode", "statusReaction", "welcomeMessage", "goodbyeMessage"]) {
    const input = elements.settingsForm.elements.namedItem(name);
    input.value = settings[name] ?? "";
  }
  for (const name of ["autoRead", "autoTyping", "welcomeEnabled", "goodbyeEnabled", "antiLinkEnabled", "statusAutoView", "aiEnabled"]) {
    elements.settingsForm.elements.namedItem(name).checked = Boolean(settings[name]);
  }
  renderAutoReplies(state.settings.autoReplies);
  elements.settingsState.textContent = "";
}

async function loadDashboard() {
  const [status, settings] = await Promise.all([
    apiRequest("/api/status"),
    apiRequest("/api/settings")
  ]);
  updateStatus(status);
  loadSettings(settings);
  showDashboard(true);
  clearNotice();
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(refreshStatus, 5000);
}

function signOut() {
  state.apiKey = "";
  state.settings = null;
  sessionStorage.removeItem(apiKeyStorageKey);
  elements.pairingCode.textContent = "";
  elements.pairingResult.classList.add("hidden");
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = null;
  showDashboard(false);
  elements.apiKey.value = "";
  elements.connectionLabel.textContent = "Not connected";
  elements.connectionDot.className = "status-dot";
}

function readSettingsForm() {
  const form = new FormData(elements.settingsForm);
  return {
    botName: String(form.get("botName") || "").trim(),
    ownerName: String(form.get("ownerName") || "").trim(),
    prefix: String(form.get("prefix") || "").trim(),
    mode: String(form.get("mode")),
    autoRead: form.has("autoRead"),
    autoTyping: form.has("autoTyping"),
    welcomeEnabled: form.has("welcomeEnabled"),
    goodbyeEnabled: form.has("goodbyeEnabled"),
    antiLinkEnabled: form.has("antiLinkEnabled"),
    statusAutoView: form.has("statusAutoView"),
    aiEnabled: form.has("aiEnabled"),
    statusReaction: String(form.get("statusReaction") || "").trim(),
    welcomeMessage: String(form.get("welcomeMessage") || "").trim(),
    goodbyeMessage: String(form.get("goodbyeMessage") || "").trim(),
    autoReplies: state.settings.autoReplies
  };
}

elements.loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.loginNotice.classList.add("hidden");
  clearNotice();
  state.apiKey = elements.apiKey.value.trim();
  try {
    await loadDashboard();
    sessionStorage.setItem(apiKeyStorageKey, state.apiKey);
  } catch (error) {
    showLoginNotice(error.message);
    if (error.message.startsWith("The API key was rejected")) state.apiKey = "";
  }
});

elements.signOut.addEventListener("click", signOut);
elements.refreshButton.addEventListener("click", refreshStatus);

elements.pairForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearNotice();
  elements.pairButton.disabled = true;
  elements.pairButton.textContent = "Requesting code…";
  elements.pairingResult.classList.add("hidden");
  try {
    const phoneNumber = elements.phoneNumber.value.trim().replace(/^\+/, "");
    const result = await apiRequest("/api/pair", { method: "POST", body: { phoneNumber } });
    elements.pairingCode.textContent = result.pairingCode;
    elements.pairingResult.classList.remove("hidden");
    showNotice("Pairing code received from WhatsApp. Enter it in Linked devices before it expires.");
    await refreshStatus();
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    elements.pairButton.disabled = false;
    elements.pairButton.textContent = "Request pairing code";
  }
});

elements.disconnectButton.addEventListener("click", async () => {
  if (!window.confirm("This logs out WhatsApp and removes the saved session. You will need to pair again. Continue?")) return;
  elements.disconnectButton.disabled = true;
  clearNotice();
  try {
    await apiRequest("/api/disconnect", { method: "POST", body: {} });
    elements.pairingResult.classList.add("hidden");
    showNotice("WhatsApp session disconnected and removed.");
    await refreshStatus();
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    elements.disconnectButton.disabled = false;
  }
});

elements.addReply.addEventListener("click", () => {
  const trigger = elements.replyTrigger.value.trim();
  const response = elements.replyResponse.value.trim();
  if (!trigger || !response) {
    showNotice("Enter both an automatic-reply trigger and response.", true);
    return;
  }
  if (state.settings.autoReplies.length >= 50) {
    showNotice("You can configure up to 50 automatic replies.", true);
    return;
  }
  state.settings.autoReplies.push({ trigger, response });
  renderAutoReplies(state.settings.autoReplies);
  elements.replyTrigger.value = "";
  elements.replyResponse.value = "";
  elements.settingsState.textContent = "Unsaved changes";
  clearNotice();
});

elements.settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.saveSettings.disabled = true;
  elements.saveSettings.textContent = "Saving…";
  clearNotice();
  try {
    const updated = await apiRequest("/api/settings", {
      method: "POST",
      body: readSettingsForm()
    });
    loadSettings(updated);
    showNotice("Settings saved.");
  } catch (error) {
    showNotice(error.message, true);
  } finally {
    elements.saveSettings.disabled = false;
    elements.saveSettings.textContent = "Save settings";
  }
});

if (state.apiKey) {
  loadDashboard().catch((error) => {
    if (error.message.startsWith("The API key was rejected")) signOut();
    showLoginNotice(error.message);
  });
} else {
  showDashboard(false);
}
