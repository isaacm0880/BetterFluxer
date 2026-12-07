const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("node:crypto");
const test = require("node:test");
const asar = require("@electron/asar");
const {
  getDefaultInstallRoots,
  getFluxerAppPath,
  resolvePaths,
  patchPackedPreload,
  unpatchPackedPreload
} = require("../scripts/lib/fluxer-injector-utils");

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "betterfluxer-injector-"));
}

test("getDefaultInstallRoots returns linux defaults in priority order", () => {
  const roots = getDefaultInstallRoots("linux");
  assert.ok(Array.isArray(roots));
  assert.ok(roots.length >= 2);
  assert.match(roots[0], /\.fluxer[\/\\]fluxer$/);
  assert.match(roots[1], /fluxer_app$/);
});

test("getFluxerAppPath supports direct app folder layout", () => {
  const root = createTempDir();
  const preloadPath = path.join(root, "resources", "app.asar.unpacked", "src-electron", "dist", "preload", "index.js");
  fs.mkdirSync(path.dirname(preloadPath), { recursive: true });
  fs.writeFileSync(preloadPath, "// preload", "utf8");

  const appPath = getFluxerAppPath({ installRoot: root });
  assert.equal(appPath, root);
});

test("getFluxerAppPath picks latest app version folder", () => {
  const installRoot = createTempDir();
  fs.mkdirSync(path.join(installRoot, "app-0.0.8"), { recursive: true });
  fs.mkdirSync(path.join(installRoot, "app-0.0.9"), { recursive: true });

  const appPath = getFluxerAppPath({ installRoot });
  assert.equal(appPath, path.join(installRoot, "app-0.0.9"));
});

test("packed preload reinjects and restores the original archive with unpacked entries", async () => {
  const root = createTempDir();
  const source = path.join(root, "source");
  const appPath = path.join(root, "fluxer");
  const resources = path.join(appPath, "resources");
  const preload = path.join(source, "dist", "preload", "index.cjs");
  const nativeFile = path.join(source, "native", "addon.node");
  fs.mkdirSync(path.dirname(preload), { recursive: true });
  fs.mkdirSync(path.dirname(nativeFile), { recursive: true });
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(preload, "// Fluxer preload\n");
  fs.writeFileSync(nativeFile, "native fixture");
  const paths = resolvePaths(appPath);
  const checksum = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  try {
    await asar.createPackageWithOptions(source, paths.asarPath, { unpack: "**/*.node" });
    const originalChecksum = checksum(paths.asarPath);
    const plugin = [{ id: "Fixture", name: "Fixture", code: "module.exports = class Fixture { start() {} stop() {} };" }];
    await patchPackedPreload(paths, plugin);
    assert.equal(checksum(paths.backupAsarPath), originalChecksum);
    assert.equal(asar.statFile(paths.asarPath, "native/addon.node").unpacked, true);
    assert.equal(fs.readFileSync(path.join(paths.unpackedPath, "native", "addon.node"), "utf8"), "native fixture");
    await patchPackedPreload(paths, plugin);
    const injected = asar.extractFile(paths.asarPath, paths.packedPreloadEntry).toString("utf8");
    assert.equal(injected.split("// BetterFluxer Injector Start").length - 1, 1);
    assert.equal(checksum(paths.backupAsarPath), originalChecksum);
    unpatchPackedPreload(paths);
    assert.equal(checksum(paths.asarPath), originalChecksum);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
