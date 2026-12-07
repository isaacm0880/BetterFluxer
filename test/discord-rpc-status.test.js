const assert = require("node:assert/strict");
const test = require("node:test");
const DiscordRPCEmu = require("../nw/plugins/DiscordRPCEmu");

function makeHarness(initialStatus, readOk = true) {
  const instanceKey = "https://web.fluxer.app/api";
  const route = `/api/${encodeURIComponent(instanceKey)}/v1/users/@me/settings`;
  const localValues = new Map([
    ["fluxer:auth:active-account-key", `${instanceKey}::123`],
    ["userId", "123"],
    ["token", "test-token"]
  ]);
  const stored = new Map();
  const calls = [];
  let status = initialStatus;
  const win = {
    location: { protocol: "fluxer-app:", hostname: "app" },
    localStorage: { getItem: (key) => localValues.get(key) ?? null },
    navigator: {},
    fetch: async (url, options) => {
      calls.push({ url, options });
      assert.equal(url, route);
      assert.equal(options.headers.Authorization, "test-token");
      if (options.method === "GET") {
        return readOk
          ? { ok: true, json: async () => ({ custom_status: status }) }
          : { ok: false, status: 404 };
      }
      assert.equal(options.method, "PATCH");
      status = JSON.parse(options.body).custom_status;
      return { ok: true };
    }
  };
  const api = {
    app: { getWindow: () => win },
    storage: {
      get: (key, fallback) => stored.has(key) ? stored.get(key) : fallback,
      set: (key, value) => stored.set(key, value),
      delete: (key) => stored.delete(key)
    },
    logger: { info() {} }
  };
  const plugin = new DiscordRPCEmu(api);
  plugin.localBridgeEnabled = false;
  return { plugin, calls, stored, route, getStatus: () => status };
}

test("RPC status uses the scoped Fluxer route and restores the previous status", async () => {
  const previous = { text: "Original", emoji_name: "✨", expires_at: "2099-01-01T00:00:00.000Z" };
  const harness = makeHarness(previous);
  const { plugin, calls, stored, route } = harness;
  const activity = {
    type: 0,
    name: "Codex",
    details: "Running wild",
    state: "burning all those tokens",
    assets: { large_image: "artwork-id", large_text: "Codex artwork" },
    timestamps: { start: Date.now() - 45000 }
  };
  assert.equal(await plugin.maybeCaptureActivity({ cmd: "SET_ACTIVITY", data: { activity } }), true);
  assert.equal(harness.getStatus().text, "🎮 Codex · Running wild — burning all those tokens");
  assert.deepEqual(stored.get("discordRpcEmu:lastActivity"), activity);
  assert.equal(plugin.statusSyncOwnsStatus, true);
  assert.equal(await plugin.maybeCaptureActivity({ cmd: "CLEAR_ACTIVITY", data: {} }), true);
  assert.equal(plugin.lastBridgeActivity, null);
  assert.deepEqual(harness.getStatus(), previous);
  assert.equal(stored.has("discordRpcEmu:lastActivity"), false);
  assert.equal(plugin.statusSyncOwnsStatus, false);
  assert.equal(stored.get("statusSyncOwnsStatus"), false);
  assert.deepEqual(calls.map((call) => [call.options.method, call.url]), [
    ["GET", route], ["PATCH", route], ["PATCH", route]
  ]);
});

test("RPC pipe fallback omits a fabricated timer", () => {
  const { plugin } = makeHarness(null);
  assert.equal(plugin.buildProgressSuffix(null, null), "");
  assert.equal(plugin.buildNowPlayingTextFromWindowsMedia({
    ok: true,
    hasSession: true,
    source: "discord-rpc-pipe",
    name: "Codex",
    details: "Running wild",
    state: "burning all those tokens",
    positionMs: 45000,
    timestamps: { start: Date.now() - 45000 }
  }), "🎮 Codex · Running wild — burning all those tokens");
});

test("RPC clear restores an empty status and a failed read prevents publishing", async () => {
  const empty = makeHarness(null);
  assert.equal(await empty.plugin.maybeCaptureActivity({ cmd: "SET_ACTIVITY", data: { activity: { type: 0, details: "Test game" } } }), true);
  assert.equal(await empty.plugin.maybeCaptureActivity({ cmd: "CLEAR_ACTIVITY", data: {} }), true);
  assert.equal(empty.getStatus(), null);

  const unreadable = makeHarness({ text: "Keep me" }, false);
  unreadable.plugin.lastBridgeActivity = { type: 0, details: "Test game" };
  unreadable.plugin.lastBridgeActivityAt = Date.now();
  await assert.rejects(unreadable.plugin.applyNowPlayingFromSources(), /Could not read/);
  assert.equal(unreadable.calls.length, 1);
  assert.deepEqual(unreadable.getStatus(), { text: "Keep me" });
});

test("confirmed empty bridge session restores status, but request failure leaves it in place", async () => {
  const previous = { text: "Previous" };
  const empty = makeHarness(previous);
  await empty.plugin.maybeCaptureActivity({ cmd: "SET_ACTIVITY", data: { activity: { name: "Playden" } } });
  empty.plugin.localBridgeEnabled = true;
  empty.plugin.api.network = { fetchJson: async () => ({ ok: true, hasSession: false, source: "tuna-file" }) };
  assert.equal(await empty.plugin.syncNowPlayingNow(), true);
  assert.deepEqual(empty.getStatus(), previous);
  assert.equal(empty.plugin.statusSyncOwnsStatus, false);
  assert.equal(empty.stored.has("discordRpcEmu:lastActivity"), false);

  const failed = makeHarness(previous);
  await failed.plugin.maybeCaptureActivity({ cmd: "SET_ACTIVITY", data: { activity: { name: "Playden" } } });
  failed.plugin.localBridgeEnabled = true;
  failed.plugin.api.network = { fetchJson: async () => ({ ok: false, hasSession: false, error: "temporary failure" }) };
  assert.equal(await failed.plugin.syncNowPlayingNow(), false);
  assert.equal(failed.getStatus().text, "🎮 Codex · Running wild — burning all those tokens");
  assert.equal(failed.plugin.statusSyncOwnsStatus, true);
  assert.equal(failed.stored.has("discordRpcEmu:lastActivity"), true);
});
