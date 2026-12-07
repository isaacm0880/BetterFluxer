class MiniEmitter {
  constructor() {
    this._events = new Map();
  }

  on(event, handler) {
    if (typeof handler !== "function") return this;
    const key = String(event || "");
    if (!this._events.has(key)) this._events.set(key, new Set());
    this._events.get(key).add(handler);
    return this;
  }

  once(event, handler) {
    if (typeof handler !== "function") return this;
    const wrapped = (...args) => {
      this.off(event, wrapped);
      handler(...args);
    };
    return this.on(event, wrapped);
  }

  off(event, handler) {
    const key = String(event || "");
    const set = this._events.get(key);
    if (!set) return this;
    set.delete(handler);
    if (set.size === 0) this._events.delete(key);
    return this;
  }

  emit(event, ...args) {
    const key = String(event || "");
    const set = this._events.get(key);
    if (!set) return false;
    for (const handler of Array.from(set)) {
      try {
        handler(...args);
      } catch (_) {}
    }
    return true;
  }
}

const RPC_CUSTOM_STATUS_FALLBACK = "🎮 Codex · Running wild — burning all those tokens";

module.exports = class DiscordRPCEmuPlugin {
  constructor(api) {
    this.api = api;
    this.previous = null;
    this.clients = new Set();
    this.globalClientId = this.api.storage.get("registeredClientId", "");
    this.bridgeSocket = null;
    this.bridgePort = null;
    this.bridgeReconnectTimer = null;
    this.bridgeWatchdogTimer = null;
    this.bridgeStarted = false;
    this.bridgeNonce = 0;
    this.lastBridgeSocketEventAt = 0;
    this.statusSyncEnabled = this.api.storage.get("statusSyncEnabled", true) !== false;
    this.statusPollTimer = null;
    this.lastBridgeActivity = null;
    this.lastBridgeActivityAt = 0;
    this.lastAppliedStatusText = "";
    this.lastStatusApplyAt = 0;
    this.cachedStatusEndpoint = this.api.storage.get("statusSyncEndpoint", null);
    this.captureStatusEndpointArmed = false;
    this.fetchRestore = null;
    this.localBridgeEnabled = this.api.storage.get("localBridgeEnabled", true) !== false;
    this.localBridgePort = Number.parseInt(String(this.api.storage.get("localBridgePort", "21864")), 10) || 21864;
    this.localBridgeToken = String(this.api.storage.get("localBridgeToken", "") || "");
    this.statusSyncIntervalMs = Number.parseInt(String(this.api.storage.get("statusSyncIntervalMs", "10000")), 10) || 10000;
    this.lastWindowsMedia = null;
    this.lastWindowsMediaAt = 0;
    this.lastWindowsMediaError = "";
    this.debugDetection = this.api.storage.get("debugDetection", false) === true;
    this.savedUserCustomStatus = this.normalizeCustomStatusValue(this.api.storage.get("savedUserCustomStatus", null));
    this.statusSyncOwnsStatus = this.api.storage.get("statusSyncOwnsStatus", false) === true;
    this.statusMutationDepth = 0;
  }

  start() {
    const win = this.api.app.getWindow?.();
    if (!win) return;

    this.previous = win.DiscordRPC;
    const plugin = this;

    class DiscordRPCClient extends MiniEmitter {
      constructor(options = {}) {
        super();
        this.options = options || {};
        this.transport = this.options.transport || "ipc";
        this.clientId = "";
        this.user = {
          id: "betterfluxer-rpc-user",
          username: "BetterFluxer",
          discriminator: "0000",
          avatar: null
        };
        this._activity = plugin.api.storage.get("discordRpcEmu:lastActivity", null);
        this._connected = false;
        plugin.clients.add(this);
      }

      async login(data = {}) {
        this.clientId = String(data.clientId || plugin.globalClientId || "");
        if (this.clientId) {
          plugin.globalClientId = this.clientId;
          plugin.api.storage.set("registeredClientId", this.clientId);
        }
        this._connected = true;
        this.emit("connected");
        this.emit("ready");
        return { client_id: this.clientId };
      }

      async setActivity(activity = {}) {
        this._activity = activity && typeof activity === "object" ? { ...activity } : {};
        plugin.api.storage.set("discordRpcEmu:lastActivity", this._activity);
        this.emit("activityUpdate", this._activity);
        return true;
      }

      async clearActivity() {
        this._activity = null;
        plugin.api.storage.delete("discordRpcEmu:lastActivity");
        this.emit("activityUpdate", null);
        return true;
      }

      async request(command, args = {}) {
        const cmd = String(command || "").toUpperCase();
        if (cmd === "SET_ACTIVITY") {
          await this.setActivity(args.activity || args);
          return { ok: true };
        }
        if (cmd === "CLEAR_ACTIVITY") {
          await this.clearActivity();
          return { ok: true };
        }
        if (cmd === "GET_ACTIVITY") {
          return { activity: this._activity };
        }
        return { ok: true, command, args };
      }

      async subscribe() {
        return true;
      }

      async unsubscribe() {
        return true;
      }

      getActivity() {
        return this._activity;
      }

      async destroy() {
        this._connected = false;
        this.emit("disconnected");
        plugin.clients.delete(this);
        return true;
      }
    }

    win.DiscordRPC = {
      register: (clientId) => {
        const value = String(clientId || "");
        plugin.globalClientId = value;
        plugin.api.storage.set("registeredClientId", value);
      },
      Client: DiscordRPCClient
    };

    win.__betterFluxerDiscordRPCEmu = {
      getRegisteredClientId: () => plugin.globalClientId,
      getLastActivity: () => plugin.api.storage.get("discordRpcEmu:lastActivity", null),
      listClients: () =>
        Array.from(plugin.clients).map((client) => ({
          clientId: client.clientId || "",
          connected: Boolean(client._connected),
          transport: client.transport || "ipc"
        })),
      getBridgeState: () => ({
        connected: Boolean(plugin.bridgeSocket && plugin.bridgeSocket.readyState === 1),
        port: plugin.bridgePort,
        started: plugin.bridgeStarted
      }),
      getStatusSyncState: () => ({
        enabled: Boolean(plugin.statusSyncEnabled),
        intervalMs: plugin.statusSyncIntervalMs,
        lastAppliedStatusText: plugin.lastAppliedStatusText || "",
        lastStatusApplyAt: plugin.lastStatusApplyAt || 0,
        cachedEndpoint: plugin.cachedStatusEndpoint || null,
        savedUserCustomStatus: plugin.savedUserCustomStatus,
        statusSyncOwnsStatus: Boolean(plugin.statusSyncOwnsStatus),
        localBridgeEnabled: Boolean(plugin.localBridgeEnabled),
        localBridgePort: plugin.localBridgePort,
        hasRecentWindowsMedia: Boolean(plugin.lastWindowsMedia && Date.now() - plugin.lastWindowsMediaAt < 30000)
      })
    };

    this.startBridge();
    this.installFetchStatusCapture();
    this.startStatusSync();
    this.api.logger.info("DiscordRPCEmu enabled.");
  }

  stop() {
    const win = this.api.app.getWindow?.();
    if (win) {
      for (const client of Array.from(this.clients)) {
        try {
          client.destroy();
        } catch (_) {}
      }
      this.clients.clear();

      try {
        delete win.__betterFluxerDiscordRPCEmu;
      } catch (_) {}

      if (this.previous === undefined || this.previous === null) {
        try {
          delete win.DiscordRPC;
        } catch (_) {}
      } else {
        win.DiscordRPC = this.previous;
      }
    }

    this.stopBridge();
    this.stopStatusSync();
    this.uninstallFetchStatusCapture();
    this.previous = null;
    this.api.patcher.unpatchAll();
    this.api.logger.info("DiscordRPCEmu disabled.");
  }

  getSettingsSchema() {
    return {
      title: "Discord RPC Emu",
      description: "Bridge and status sync behavior.",
      controls: [
        { key: "statusSyncEnabled", type: "boolean", label: "Enable status sync", value: this.statusSyncEnabled },
        { key: "statusSyncIntervalMs", type: "range", label: "Update interval (ms)", min: 1000, max: 60000, step: 1000, value: this.statusSyncIntervalMs },
        { key: "localBridgeEnabled", type: "boolean", label: "Enable local bridge", value: this.localBridgeEnabled },
        { key: "debugDetection", type: "boolean", label: "Enable debug detection logs", value: this.debugDetection },
        { key: "localBridgePort", type: "text", label: "Local bridge port (1024-65535)", value: String(this.localBridgePort) },
        { key: "localBridgeToken", type: "text", label: "Local bridge token", value: this.localBridgeToken || "" },
        { key: "testBridgeReconnect", type: "button", label: "Restart local bridge", note: "Reconnects bridge using current settings." },
        { key: "testSyncNow", type: "button", label: "Sync now-playing now", note: "Runs an immediate status sync." },
        { key: "testStatusState", type: "button", label: "Get status sync state", note: "Returns current status sync diagnostics." }
      ]
    };
  }

  setSettingValue(key, value) {
    const k = String(key || "");
    if (k === "testBridgeReconnect") {
      this.stopBridge();
      if (this.localBridgeEnabled) this.startBridge();
      return this.getBridgeState();
    }
    if (k === "testSyncNow") {
      return this.syncNowPlayingNow()
        .then(() => this.getStatusSyncState())
        .catch((err) => ({ ok: false, error: err && err.message ? err.message : "sync failed" }));
    }
    if (k === "testStatusState") {
      return this.getStatusSyncState();
    }
    if (k === "statusSyncEnabled") {
      this.statusSyncEnabled = Boolean(value);
      if (this.statusSyncEnabled) this.startStatusSync();
      else this.stopStatusSync();
    }
    if (k === "statusSyncIntervalMs") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 1000 && n <= 60000) {
        this.statusSyncIntervalMs = Math.round(n);
        if (this.statusSyncEnabled) {
          this.stopStatusSync();
          this.startStatusSync();
        }
      }
    }
    if (k === "localBridgeEnabled") {
      this.localBridgeEnabled = Boolean(value);
      this.stopBridge();
      if (this.localBridgeEnabled) this.startBridge();
    }
    if (k === "debugDetection") {
      this.debugDetection = Boolean(value);
    }
    if (k === "localBridgePort") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 1024 && n <= 65535) {
        this.localBridgePort = Math.round(n);
        this.stopBridge();
        if (this.localBridgeEnabled) this.startBridge();
      }
    }
    if (k === "localBridgeToken") {
      this.localBridgeToken = String(value || "");
    }
    try {
      this.api.storage.set("statusSyncEnabled", this.statusSyncEnabled);
      this.api.storage.set("statusSyncIntervalMs", this.statusSyncIntervalMs);
      this.api.storage.set("localBridgeEnabled", this.localBridgeEnabled);
      this.api.storage.set("debugDetection", this.debugDetection);
      this.api.storage.set("localBridgePort", this.localBridgePort);
      this.api.storage.set("localBridgeToken", this.localBridgeToken);
    } catch (_e) {}
    return {
      statusSyncEnabled: this.statusSyncEnabled,
      statusSyncIntervalMs: this.statusSyncIntervalMs,
      localBridgeEnabled: this.localBridgeEnabled,
      debugDetection: this.debugDetection,
      localBridgePort: this.localBridgePort,
      localBridgeToken: this.localBridgeToken
    };
  }

  debugLog(message, extra) {
    if (!this.debugDetection) return;
    if (typeof extra !== "undefined") {
      this.api.logger.info(`[debug] ${String(message || "")} ${JSON.stringify(extra)}`);
      return;
    }
    this.api.logger.info(`[debug] ${String(message || "")}`);
  }

  installFetchStatusCapture() {
    const win = this.api.app.getWindow?.();
    if (!win || typeof win.fetch !== "function" || this.fetchRestore) return;

    const plugin = this;
    const originalFetch = win.fetch.bind(win);
    this.fetchRestore = () => {
      try {
        win.fetch = originalFetch;
      } catch (_) {}
      this.fetchRestore = null;
    };

    win.fetch = async function betterFluxerStatusCapture(input, init) {
      const method = String((init && init.method) || "GET").toUpperCase();
      const url = typeof input === "string" ? input : input && input.url ? String(input.url) : "";
      const bodyRaw = init && typeof init.body === "string" ? init.body : "";
      let bodyJson = null;

      if ((method === "PATCH" || method === "PUT" || method === "POST") && bodyRaw) {
        try {
          bodyJson = JSON.parse(bodyRaw);
        } catch (_) {
          bodyJson = null;
        }
      }

      let response;
      try {
        response = await originalFetch(input, init);
      } catch (err) {
        throw err;
      }

      if (response && response.ok && bodyJson && typeof bodyJson === "object") {
        const capturedCustomStatus = plugin.extractCustomStatusFromPayload(bodyJson);
        const hasCustomStatus =
          Object.prototype.hasOwnProperty.call(bodyJson, "custom_status") ||
          (bodyJson.status &&
            typeof bodyJson.status === "object" &&
            Object.prototype.hasOwnProperty.call(bodyJson.status, "custom_status"));
        if (hasCustomStatus) {
          // Auto-learn successful status endpoint from real app traffic.
          if (plugin.captureStatusEndpointArmed || !plugin.cachedStatusEndpoint) {
            plugin.cachedStatusEndpoint = { method, url, body: bodyJson };
            plugin.api.storage.set("statusSyncEndpoint", plugin.cachedStatusEndpoint);
            plugin.captureStatusEndpointArmed = false;
            plugin.api.logger.info(`DiscordRPCEmu: captured status endpoint ${method} ${url}`);
          }
          if (plugin.statusMutationDepth <= 0) {
            plugin.savedUserCustomStatus = capturedCustomStatus;
            plugin.api.storage.set("savedUserCustomStatus", capturedCustomStatus);
            plugin.statusSyncOwnsStatus = false;
            plugin.api.storage.set("statusSyncOwnsStatus", false);
          }
        }
      }

      return response;
    };
  }

  uninstallFetchStatusCapture() {
    if (typeof this.fetchRestore === "function") {
      try {
        this.fetchRestore();
      } catch (_) {}
    }
    this.fetchRestore = null;
  }

  startStatusSync() {
    if (!this.statusSyncEnabled) return;
    if (this.statusPollTimer) return;
    const intervalMs = Number.isFinite(Number(this.statusSyncIntervalMs))
      ? Math.max(1000, Math.min(60000, Math.round(Number(this.statusSyncIntervalMs))))
      : 10000;
    this.statusPollTimer = setInterval(() => {
      this.applyNowPlayingFromSources().catch(() => {});
    }, intervalMs);
    this.applyNowPlayingFromSources().catch(() => {});
  }

  stopStatusSync() {
    if (this.statusPollTimer) {
      clearInterval(this.statusPollTimer);
      this.statusPollTimer = null;
    }
  }

  getAuthToken() {
    const win = this.api.app.getWindow?.();
    const ls = win?.localStorage;
    if (!ls || typeof ls.getItem !== "function") return "";
    const raw = ls.getItem("token") || ls.getItem("fluxer_token") || ls.getItem("auth_token") || "";
    const token = String(raw || "").trim();
    if (!token) return "";
    if ((token.startsWith("\"") && token.endsWith("\"")) || (token.startsWith("'") && token.endsWith("'"))) {
      return token.slice(1, -1);
    }
    return token;
  }

  getFluxerCustomStatusUrl() {
    const win = this.api.app.getWindow?.();
    if (!win || win.location?.protocol !== "fluxer-app:" || win.location?.hostname !== "app") return "";
    const accountKey = String(win.localStorage?.getItem("fluxer:auth:active-account-key") || "");
    const separator = accountKey.lastIndexOf("::");
    if (separator <= 0 || separator === accountKey.length - 2) return "";
    const instanceKey = accountKey.slice(0, separator);
    const accountUserId = accountKey.slice(separator + 2);
    const currentUserId = win.localStorage?.getItem("userId");
    if (currentUserId && currentUserId !== accountUserId) return "";
    try {
      const endpoint = new URL(instanceKey);
      if (!/^https?:$/.test(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return "";
    } catch (_) {
      return "";
    }
    // Fluxer 2026.1129 desktop routes REST through the active instance's scoped local API.
    return `/api/${encodeURIComponent(instanceKey)}/v1/users/@me/settings`;
  }

  normalizeCustomStatusValue(value) {
    if (!value || typeof value !== "object") return null;
    const text = String(value.text || "").trim();
    const emojiName = String(value.emoji_name || value.emojiName || "").trim();
    const emojiId =
      value.emoji_id != null
        ? String(value.emoji_id).trim()
        : value.emojiId != null
          ? String(value.emojiId).trim()
          : "";
    const expiresAt =
      value.expires_at != null
        ? String(value.expires_at).trim()
        : value.expiresAt != null
          ? String(value.expiresAt).trim()
          : "";
    if (!text && !emojiName && !emojiId) return null;
    const out = {};
    if (text) out.text = text;
    if (emojiName) out.emoji_name = emojiName;
    if (emojiId) out.emoji_id = emojiId;
    if (expiresAt) out.expires_at = expiresAt;
    return out;
  }

  extractCustomStatusFromPayload(payload) {
    const body = payload && typeof payload === "object" ? payload : null;
    if (!body) return null;
    if (Object.prototype.hasOwnProperty.call(body, "custom_status")) {
      return this.normalizeCustomStatusValue(body.custom_status);
    }
    if (body.status && typeof body.status === "object" && Object.prototype.hasOwnProperty.call(body.status, "custom_status")) {
      return this.normalizeCustomStatusValue(body.status.custom_status);
    }
    return null;
  }

  withPluginStatusMutation(task) {
    this.statusMutationDepth += 1;
    return Promise.resolve()
      .then(task)
      .finally(() => {
        this.statusMutationDepth = Math.max(0, this.statusMutationDepth - 1);
      });
  }

  async readCurrentFluxerCustomStatus() {
    const win = this.api.app.getWindow?.();
    const url = this.getFluxerCustomStatusUrl();
    const token = this.getAuthToken();
    if (!win || typeof win.fetch !== "function" || !url || !token) return undefined;
    try {
      const res = await win.fetch(url, {
        method: "GET",
        headers: { Accept: "application/json", Authorization: token }
      });
      if (!res?.ok) return undefined;
      const payload = await res.json();
      if (!payload || typeof payload !== "object" || !Object.prototype.hasOwnProperty.call(payload, "custom_status")) return undefined;
      return this.normalizeCustomStatusValue(payload.custom_status);
    } catch (_) {
      return undefined;
    }
  }

  async ensureSavedUserCustomStatus() {
    if (this.statusSyncOwnsStatus) return this.savedUserCustomStatus;
    const currentStatus = await this.readCurrentFluxerCustomStatus();
    if (currentStatus === undefined) throw new Error("Could not read the current Fluxer custom status");
    this.savedUserCustomStatus = currentStatus;
    this.api.storage.set("savedUserCustomStatus", currentStatus);
    return currentStatus;
  }

  formatClock(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return "";
    const totalSec = Math.floor(n / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  buildProgressSuffix(positionMs, durationMs) {
    if (positionMs == null) return "";
    const pos = Number(positionMs);
    if (!Number.isFinite(pos) || pos < 0) return "";
    const posText = this.formatClock(pos);
    const dur = Number(durationMs);
    if (Number.isFinite(dur) && dur > 0) {
      return ` (${posText}/${this.formatClock(dur)})`;
    }
    return ` (${posText})`;
  }

  buildNowPlayingTextFromActivity(activity) {
    const a = activity && typeof activity === "object" ? activity : {};
    return a.name || a.details || a.state ? RPC_CUSTOM_STATUS_FALLBACK : "";
  }

  getMediaSessionNowPlayingText() {
    const win = this.api.app.getWindow?.();
    const md = win?.navigator?.mediaSession?.metadata;
    if (!md) return "";
    const title = String(md.title || "").trim();
    const artist = String(md.artist || "").trim();
    const album = String(md.album || "").trim();
    let text = title;
    if (artist) text = text ? `${title} - ${artist}` : artist;
    if (!text && album) text = album;
    if (!text) return "";
    text = `🎵 Listening to ${text}`;
    if (text.length > 120) text = text.slice(0, 117) + "...";
    return text;
  }

  buildNowPlayingTextFromWindowsMedia(media) {
    const m = media && typeof media === "object" ? media : null;
    if (!m || !m.ok || !m.hasSession) return "";
    if (String(m.source || "").toLowerCase() === "discord-rpc-pipe") return RPC_CUSTOM_STATUS_FALLBACK;
    const kind = String(m.kind || "").toLowerCase();
    const source = String(m.source || "").toLowerCase();
    const isNerdMode = source === "nerd-mode" || kind === "system";
    const hasTrackMetadata = Boolean(String(m.title || "").trim() || String(m.artist || "").trim() || String(m.albumTitle || "").trim());
    const hasRpcGameMarkers = kind === "game";
    const hasExplicitGameType =
      (typeof m.activityType === "number" && Number.isFinite(m.activityType) && m.activityType === 0) ||
      (typeof m.activityType === "string" && m.activityType.trim() !== "" && Number(m.activityType) === 0);
    const isGame = hasRpcGameMarkers || (hasExplicitGameType && !hasTrackMetadata);
    const prefix = isNerdMode ? "⚙️ " : isGame ? "🎮 Playing " : "🎵 Listening to ";

    const name = String(m.name || "").trim();
    const details = String(m.details || "").trim();
    const state = String(m.state || "").trim();
    const title = String(m.title || "").trim();
    const artist = String(m.artist || "").trim();
    const album = String(m.albumTitle || "").trim();
    let text = details || title || name;
    if (state) text = text ? `${text} - ${state}` : state;
    if (!text && artist) text = artist;
    if (!text && title && artist) text = `${title} - ${artist}`;
    if (!text && album) text = album;
    if (!text) return "";
    text += this.buildProgressSuffix(m.positionMs, m.durationMs);
    text = `${prefix}${text}`;
    if (text.length > 120) text = text.slice(0, 117) + "...";
    return text;
  }

  async queryWindowsMediaNowPlayingText() {
    if (!this.localBridgeEnabled) return "";
    const port = Number(this.localBridgePort || 21864);
    if (!Number.isFinite(port) || port <= 0) return null;
    const tokenQuery = this.localBridgeToken ? `?token=${encodeURIComponent(this.localBridgeToken)}` : "";
    const urlCandidates = [
      `http://127.0.0.1:${port}/now-playing${tokenQuery}`,
      `http://127.0.0.1:${port}/windows/media${tokenQuery}`
    ];

    try {
      let payload = null;
      let lastError = "";
      for (const url of urlCandidates) {
        try {
          if (this.api.network && typeof this.api.network.fetchJson === "function") {
            // Use injector IPC-backed network helper when available (bypasses renderer CSP).
            try {
              payload = await this.api.network.fetchJson(url);
            } catch (_networkError) {
              payload = null;
            }
          }
          if (!payload) {
            const win = this.api.app.getWindow?.();
            if (!win || typeof win.fetch !== "function") return null;
            const res = await win.fetch(url);
            if (!res || !res.ok) {
              let bodyText = "";
              try {
                bodyText = await res.text();
              } catch (_) {
                bodyText = "";
              }
              let parsedError = "";
              if (bodyText) {
                try {
                  const parsed = JSON.parse(bodyText);
                  parsedError = String((parsed && parsed.error) || "");
                } catch (_) {
                  parsedError = "";
                }
              }
              lastError =
                `HTTP ${res ? res.status : "unknown"} for ${url}` +
                (parsedError ? ` | ${parsedError}` : "") +
                (bodyText && !parsedError ? ` | ${bodyText.slice(0, 240)}` : "");
              continue;
            }
            payload = await res.json();
          }
          if (payload) break;
        } catch (error) {
          lastError = String((error && error.message) || error || "unknown");
        }
      }
      if (!payload) {
        this.lastWindowsMediaError = lastError || "Bridge request failed";
        this.debugLog("windows-media-query-failed", { error: this.lastWindowsMediaError });
        return null;
      }
      if (payload.ok !== true) {
        this.lastWindowsMediaError = String(payload.error || "Bridge returned ok=false");
        this.debugLog("windows-media-query-failed", { error: this.lastWindowsMediaError });
        return null;
      }
      if (payload.hasSession === false) {
        this.lastWindowsMedia = null;
        this.lastWindowsMediaAt = 0;
        this.lastWindowsMediaError = "";
        return "";
      }
      const text = this.buildNowPlayingTextFromWindowsMedia(payload);
      if (!text) {
        this.lastWindowsMediaError = "Bridge returned an active session without display text";
        return null;
      }
      this.lastWindowsMediaError = "";
      if (text) {
        this.lastWindowsMedia = payload;
        this.lastWindowsMediaAt = Date.now();
        this.debugLog("windows-media-detected", {
          title: String(payload && payload.title ? payload.title : ""),
          artist: String(payload && payload.artist ? payload.artist : ""),
          appId: String(payload && payload.appId ? payload.appId : "")
        });
      }
      return text;
    } catch (error) {
      this.lastWindowsMediaError = String((error && error.message) || error || "unknown");
      this.debugLog("windows-media-query-failed", { error: this.lastWindowsMediaError });
      return null;
    }
  }

  async getPreferredNowPlayingText() {
    const now = Date.now();
    if (this.localBridgeEnabled) {
      const fromWindowsMedia = await this.queryWindowsMediaNowPlayingText();
      if (fromWindowsMedia === null) return null;
      if (fromWindowsMedia) {
        this.debugLog("source-selected", { source: "windows-media", text: fromWindowsMedia });
        return fromWindowsMedia;
      }
      if (this.lastBridgeActivity) this.broadcastEvent("activityUpdate", null);
      this.lastBridgeActivity = null;
      this.lastBridgeActivityAt = 0;
      this.api.storage.delete("discordRpcEmu:lastActivity");
    } else if (this.lastBridgeActivity && now - this.lastBridgeActivityAt < 120000) {
      const fromBridge = this.buildNowPlayingTextFromActivity(this.lastBridgeActivity);
      if (fromBridge) {
        this.debugLog("source-selected", { source: "discord-rpc-bridge", text: fromBridge });
        return fromBridge;
      }
    }
    const fromMediaSession = this.getMediaSessionNowPlayingText();
    if (fromMediaSession) {
      this.debugLog("source-selected", { source: "navigator.mediaSession", text: fromMediaSession });
    } else {
      this.debugLog("source-selected", { source: "none" });
    }
    return fromMediaSession;
  }

  async applyNowPlayingFromSources() {
    if (!this.statusSyncEnabled) return false;
    const text = await this.getPreferredNowPlayingText();
    if (text === null) return false;
    if (!text) {
      if (!this.statusSyncOwnsStatus && !this.lastAppliedStatusText) return false;
      const restored = this.savedUserCustomStatus
        ? await this.restoreFluxerCustomStatus(this.savedUserCustomStatus)
        : await this.clearFluxerCustomStatus();
      if (restored) {
        this.lastAppliedStatusText = "";
        this.lastStatusApplyAt = Date.now();
        this.statusSyncOwnsStatus = false;
        this.api.storage.set("statusSyncOwnsStatus", false);
      }
      return restored;
    }
    if (text === this.lastAppliedStatusText) return true;
    if (!this.statusSyncOwnsStatus) {
      await this.ensureSavedUserCustomStatus();
    }
    const ok = await this.setFluxerCustomStatus(text);
    if (ok) {
      this.lastAppliedStatusText = text;
      this.lastStatusApplyAt = Date.now();
      this.statusSyncOwnsStatus = true;
      this.api.storage.set("statusSyncOwnsStatus", true);
    }
    return ok;
  }

  async writeFluxerCustomStatus(customStatus) {
    const win = this.api.app.getWindow?.();
    const url = this.getFluxerCustomStatusUrl();
    const token = this.getAuthToken();
    if (!win || typeof win.fetch !== "function" || !url || !token) return false;
    try {
      const res = await this.withPluginStatusMutation(() => win.fetch(url, {
        method: "PATCH",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: token
        },
        body: JSON.stringify({ custom_status: customStatus })
      }));
      return Boolean(res?.ok);
    } catch (_) {
      return false;
    }
  }

  async setFluxerCustomStatus(text) {
    const statusText = String(text || "").trim();
    if (!statusText) return false;
    return this.writeFluxerCustomStatus({ text: statusText, expires_at: null });
  }

  async clearFluxerCustomStatus() {
    return this.writeFluxerCustomStatus(null);
  }

  async restoreFluxerCustomStatus(customStatus) {
    return this.writeFluxerCustomStatus(this.normalizeCustomStatusValue(customStatus));
  }

  getBridgeState() {
    return {
      connected: Boolean(this.bridgeSocket && this.bridgeSocket.readyState === 1),
      port: this.bridgePort,
      started: this.bridgeStarted
    };
  }

  getStatusSyncState() {
    return {
      enabled: Boolean(this.statusSyncEnabled),
      lastAppliedStatusText: this.lastAppliedStatusText || "",
      lastStatusApplyAt: this.lastStatusApplyAt || 0,
      cachedEndpoint: this.cachedStatusEndpoint || null,
      savedUserCustomStatus: this.savedUserCustomStatus,
      statusSyncOwnsStatus: Boolean(this.statusSyncOwnsStatus),
      hasRecentBridgeActivity: Boolean(this.lastBridgeActivity && Date.now() - this.lastBridgeActivityAt < 120000),
      captureArmed: Boolean(this.captureStatusEndpointArmed)
    };
  }

  async syncNowPlayingNow() {
    return this.applyNowPlayingFromSources();
  }

  setDebugDetection(enabled) {
    this.debugDetection = Boolean(enabled);
    this.api.storage.set("debugDetection", this.debugDetection);
    return this.debugDetection;
  }

  getDetectionDebug() {
    const mediaSessionText = this.getMediaSessionNowPlayingText();
    const bridgeText =
      this.lastBridgeActivity && Date.now() - this.lastBridgeActivityAt < 120000
        ? this.buildNowPlayingTextFromActivity(this.lastBridgeActivity)
        : "";
    const windowsText = this.buildNowPlayingTextFromWindowsMedia(this.lastWindowsMedia);
    return {
      debugDetection: Boolean(this.debugDetection),
      bridge: {
        connected: Boolean(this.bridgeSocket && this.bridgeSocket.readyState === 1),
        hasRecentActivity: Boolean(this.lastBridgeActivity && Date.now() - this.lastBridgeActivityAt < 120000),
        activityText: bridgeText || "",
        lastActivityAt: this.lastBridgeActivityAt || 0
      },
      windowsMedia: {
        enabled: Boolean(this.localBridgeEnabled),
        port: this.localBridgePort,
        tokenSet: Boolean(this.localBridgeToken),
        hasRecentData: Boolean(this.lastWindowsMedia && Date.now() - this.lastWindowsMediaAt < 30000),
        text: windowsText || "",
        lastAt: this.lastWindowsMediaAt || 0,
        lastError: this.lastWindowsMediaError || ""
      },
      mediaSession: {
        text: mediaSessionText || ""
      },
      status: {
        lastAppliedStatusText: this.lastAppliedStatusText || "",
        lastStatusApplyAt: this.lastStatusApplyAt || 0,
        cachedEndpoint: this.cachedStatusEndpoint || null
      }
    };
  }

  armStatusEndpointCapture() {
    this.captureStatusEndpointArmed = true;
    return true;
  }

  configureLocalBridge(options) {
    const opt = options && typeof options === "object" ? options : {};
    if (Object.prototype.hasOwnProperty.call(opt, "enabled")) {
      this.localBridgeEnabled = Boolean(opt.enabled);
      this.api.storage.set("localBridgeEnabled", this.localBridgeEnabled);
    }
    if (Object.prototype.hasOwnProperty.call(opt, "port")) {
      const port = Number.parseInt(String(opt.port || ""), 10);
      if (Number.isFinite(port) && port > 0) {
        this.localBridgePort = port;
        this.api.storage.set("localBridgePort", port);
      }
    }
    if (Object.prototype.hasOwnProperty.call(opt, "token")) {
      this.localBridgeToken = String(opt.token || "");
      this.api.storage.set("localBridgeToken", this.localBridgeToken);
    }
    return {
      enabled: this.localBridgeEnabled,
      port: this.localBridgePort,
      tokenSet: Boolean(this.localBridgeToken)
    };
  }

  clearCachedStatusEndpoint() {
    this.cachedStatusEndpoint = null;
    this.api.storage.delete("statusSyncEndpoint");
    return true;
  }

  async setStatusTextNow(text) {
    const value = String(text || "").trim();
    if (!value) return false;
    const ok = await this.setFluxerCustomStatus(value);
    if (ok) {
      this.lastAppliedStatusText = value;
      this.lastStatusApplyAt = Date.now();
    }
    return ok;
  }

  nextNonce() {
    this.bridgeNonce += 1;
    return `bf-rpc-${Date.now()}-${this.bridgeNonce}`;
  }

  startBridge() {
    this.bridgeStarted = true;
    this.startBridgeWatchdog();
    this.connectBridge();
  }

  stopBridge() {
    this.bridgeStarted = false;
    if (this.bridgeReconnectTimer) {
      clearTimeout(this.bridgeReconnectTimer);
      this.bridgeReconnectTimer = null;
    }
    if (this.bridgeWatchdogTimer) {
      clearInterval(this.bridgeWatchdogTimer);
      this.bridgeWatchdogTimer = null;
    }
    if (this.bridgeSocket) {
      try {
        this.bridgeSocket.close();
      } catch (_) {}
      this.bridgeSocket = null;
    }
    this.bridgePort = null;
    this.lastBridgeSocketEventAt = 0;
  }

  startBridgeWatchdog() {
    if (this.bridgeWatchdogTimer) return;
    this.bridgeWatchdogTimer = setInterval(() => {
      if (!this.bridgeStarted) return;
      const ws = this.bridgeSocket;
      if (!ws || ws.readyState !== 1) return;
      const lastEventAt = Number(this.lastBridgeSocketEventAt || 0);
      if (!lastEventAt) return;
      if (Date.now() - lastEventAt < 90000) return;
      this.api.logger.warn("DiscordRPCEmu: Discord RPC bridge went stale, reconnecting.");
      try {
        ws.close();
      } catch (_) {
        this.bridgeSocket = null;
      }
      this.scheduleBridgeReconnect(1000);
    }, 15000);
  }

  scheduleBridgeReconnect(delayMs) {
    if (!this.bridgeStarted) return;
    if (this.bridgeReconnectTimer) return;
    this.bridgeReconnectTimer = setTimeout(() => {
      this.bridgeReconnectTimer = null;
      this.connectBridge();
    }, Math.max(1000, Number(delayMs || 5000)));
  }

  getBridgeUrls() {
    const win = this.api.app.getWindow?.();
    if (!win) return [];
    const wsProxyBase =
      (win.electron && typeof win.electron.getWsProxyUrl === "function" && win.electron.getWsProxyUrl()) || "";
    if (!wsProxyBase) return [];

    const clientId = this.globalClientId || "betterfluxer-rpc-emu";
    const urls = [];
    for (let port = 6463; port <= 6472; port += 1) {
      const target = `ws://127.0.0.1:${port}/?v=1&client_id=${encodeURIComponent(clientId)}`;
      urls.push({
        port,
        url: `${wsProxyBase}?target=${encodeURIComponent(target)}`
      });
    }
    return urls;
  }

  broadcastEvent(event, payload) {
    for (const client of Array.from(this.clients)) {
      try {
        client.emit(event, payload);
      } catch (_) {}
    }
  }

  maybeCaptureActivity(message) {
    const data = message && typeof message === "object" ? message.data || message : null;
    const command = String(message?.cmd || "").toUpperCase();
    const cleared = command === "CLEAR_ACTIVITY" ||
      (data && Object.prototype.hasOwnProperty.call(data, "activity") && data.activity === null) ||
      (data && Array.isArray(data.activities) && data.activities.length === 0);
    if (cleared) {
      this.lastBridgeActivity = null;
      this.lastBridgeActivityAt = 0;
      this.api.storage.delete("discordRpcEmu:lastActivity");
      this.broadcastEvent("activityUpdate", null);
      return this.applyNowPlayingFromSources().catch(() => false);
    }
    const activity =
      (data && data.activity) ||
      (data && data.activities && Array.isArray(data.activities) && data.activities[0]) ||
      null;
    if (!activity || typeof activity !== "object") return;
    this.lastBridgeActivity = activity;
    this.lastBridgeActivityAt = Date.now();
    this.api.storage.set("discordRpcEmu:lastActivity", activity);
    this.broadcastEvent("activityUpdate", activity);
    return this.applyNowPlayingFromSources().catch(() => false);
  }

  connectBridge() {
    if (!this.bridgeStarted) return;
    if (this.bridgeSocket && this.bridgeSocket.readyState === 1) return;

    const urls = this.getBridgeUrls();
    if (!urls.length) {
      this.scheduleBridgeReconnect(10000);
      return;
    }

    const tryIndex = (index) => {
      if (!this.bridgeStarted) return;
      if (index >= urls.length) {
        this.api.logger.debug("DiscordRPCEmu: Discord RPC bridge not found, retrying.");
        this.scheduleBridgeReconnect(8000);
        return;
      }

      const candidate = urls[index];
      let settled = false;
      let ws;
      try {
        ws = new WebSocket(candidate.url);
      } catch (_) {
        tryIndex(index + 1);
        return;
      }

      const fail = () => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch (_) {}
        tryIndex(index + 1);
      };

      ws.addEventListener("open", () => {
        if (settled) return;
        settled = true;
        this.bridgeSocket = ws;
        this.bridgePort = candidate.port;
        this.lastBridgeSocketEventAt = Date.now();
        this.api.logger.info(`DiscordRPCEmu: connected Discord RPC bridge on port ${candidate.port}`);
        try {
          ws.send(
            JSON.stringify({
              cmd: "SUBSCRIBE",
              evt: "ACTIVITY_JOIN",
              args: {},
              nonce: this.nextNonce()
            })
          );
        } catch (_) {}
      });

      ws.addEventListener("message", (event) => {
        try {
          this.lastBridgeSocketEventAt = Date.now();
          const raw = typeof event.data === "string" ? event.data : "";
          if (!raw) return;
          const msg = JSON.parse(raw);
          this.broadcastEvent("discordRpcEvent", msg);
          this.maybeCaptureActivity(msg);
        } catch (_) {}
      });

      ws.addEventListener("error", () => {
        fail();
      });

      ws.addEventListener("close", () => {
        if (!settled) {
          fail();
          return;
        }
        if (this.bridgeSocket === ws) {
          this.bridgeSocket = null;
          this.bridgePort = null;
        }
        this.lastBridgeSocketEventAt = 0;
        this.scheduleBridgeReconnect(5000);
      });

      setTimeout(() => {
        if (!settled) fail();
      }, 1800);
    };

    tryIndex(0);
  }
};
