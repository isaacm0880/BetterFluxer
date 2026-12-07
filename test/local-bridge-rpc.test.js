const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const test = require("node:test");

const bridgePath = path.resolve(__dirname, "../bridge-nw/scripts/local-bridge.js");

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function rpcFrame(command, activity) {
  const body = Buffer.from(JSON.stringify({ cmd: command, args: { activity }, nonce: "test" }));
  const frame = Buffer.alloc(8 + body.length);
  frame.writeUInt32LE(1, 0);
  frame.writeUInt32LE(body.length, 4);
  body.copy(frame, 8);
  return frame;
}

async function waitFor(check, timeoutMs = 5000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for bridge state");
}

test("RPC activity stays active beyond three minutes and clears per sender", { skip: process.platform !== "linux" }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "betterfluxer-bridge-rpc-test-"));
  const rpcDir = path.join(root, "rpc");
  fs.mkdirSync(rpcDir);
  const clockFile = path.join(root, "clock-offset");
  const clockPreload = path.join(root, "clock.cjs");
  fs.writeFileSync(clockFile, "0");
  fs.writeFileSync(clockPreload,
    "const fs = require('node:fs'); const realNow = Date.now; Date.now = () => realNow() + Number(fs.readFileSync(process.env.BF_TEST_CLOCK_FILE, 'utf8'));\n");
  const port = await freePort();
  const child = spawn(process.execPath, ["--require", clockPreload, bridgePath, "--hidden"], {
    env: {
      ...process.env,
      BF_HOME_DIR: path.join(root, "home"),
      BF_RPC_DIR: rpcDir,
      BF_RPC_DIR_ONLY: "1",
      BF_BRIDGE_PORT: String(port),
      BF_BRIDGE_TOKEN: "isolated-test-token",
      BF_TUNA_JSON_PATH: path.join(root, "missing-tuna.json"),
      BF_TEST_CLOCK_FILE: clockFile
    },
    stdio: "ignore"
  });
  const sockets = [];
  const nowPlaying = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/now-playing?token=isolated-test-token`);
    return { status: response.status, body: await response.json() };
  };
  const expectSession = async (name) => waitFor(async () => {
    const result = await nowPlaying();
    return result.status === 200 && result.body.hasSession === true && result.body.name === name ? result : null;
  });
  const expectEmpty = async () => waitFor(async () => {
    const result = await nowPlaying();
    return result.status === 200 && result.body.ok === true && result.body.hasSession === false ? result : null;
  });
  const connect = async () => {
    const socket = net.createConnection(path.join(rpcDir, "discord-ipc-0"));
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    socket.on("data", () => {});
    sockets.push(socket);
    return socket;
  };
  try {
    await waitFor(async () => {
      if (child.exitCode !== null) throw new Error("Bridge exited early");
      try {
        return fs.existsSync(path.join(rpcDir, "discord-ipc-0")) && (await fetch(`http://127.0.0.1:${port}/health`)).ok;
      } catch (_) {
        return false;
      }
    });
    const first = await connect();
    first.write(rpcFrame("SET_ACTIVITY", { name: "Playden", details: "Running" }));
    await expectSession("Playden");
    fs.writeFileSync(clockFile, "181000");
    await expectSession("Playden");

    const second = await connect();
    second.write(rpcFrame("SET_ACTIVITY", { name: "Second sender" }));
    await expectSession("Second sender");
    second.write(rpcFrame("CLEAR_ACTIVITY", null));
    await expectSession("Playden");
    second.write(rpcFrame("SET_ACTIVITY", { name: "Second sender" }));
    await expectSession("Second sender");
    second.destroy();
    await expectSession("Playden");

    first.write(rpcFrame("CLEAR_ACTIVITY", null));
    await expectEmpty();
    first.write(rpcFrame("SET_ACTIVITY", { name: "Playden" }));
    await expectSession("Playden");
    first.destroy();
    await expectEmpty();

    fs.writeFileSync(path.join(root, "missing-tuna.json"), "{invalid json");
    const failedSource = await nowPlaying();
    assert.equal(failedSource.status, 502);
    assert.equal(failedSource.body.ok, false);
  } finally {
    for (const socket of sockets) socket.destroy();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
