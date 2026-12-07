#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const {
  DEFAULT_INSTALL_ROOT,
  parseArgs,
  getFluxerAppPath,
  resolvePaths,
  hasPackedPreload,
  unpatchPackedPreload,
  unpatchPreload,
  unpatchMainIpcHandlers
} = require("./lib/fluxer-injector-utils");

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dryRun = Boolean(args["dry-run"]);

  const appPath = getFluxerAppPath({
    appPath: args["app-path"],
    installRoot: args["install-root"] || DEFAULT_INSTALL_ROOT,
    version: args.version
  });

  const paths = resolvePaths(appPath);
  const packed = hasPackedPreload(paths) && !fs.existsSync(paths.preloadPath);

  // eslint-disable-next-line no-console
  console.log(`[BetterFluxer] Target app: ${appPath}`);
  // eslint-disable-next-line no-console
  console.log(`[BetterFluxer] Preload: ${packed ? `${paths.asarPath}/${paths.packedPreloadEntry}` : paths.preloadPath}`);
  // eslint-disable-next-line no-console
  if (!packed) console.log(`[BetterFluxer] Inject dir: ${paths.injectedRoot}`);

  if (dryRun) {
    // eslint-disable-next-line no-console
    console.log("[BetterFluxer] Dry run complete. No files changed.");
    return;
  }

  const result = packed ? unpatchPackedPreload(paths) : unpatchPreload(paths.preloadPath, paths.backupPreloadPath);
  if (!packed) unpatchMainIpcHandlers(paths.mainIpcHandlersPath, paths.backupMainIpcHandlersPath);
  if (!packed && fs.existsSync(paths.backupAsarPath)) {
    fs.copyFileSync(paths.backupAsarPath, paths.asarPath);
  }
  const legacyInjectorPath = path.join(paths.preloadDir, "betterfluxer.injector.js");
  if (fs.existsSync(legacyInjectorPath)) {
    fs.rmSync(legacyInjectorPath, { force: true });
  }

  if (!packed && fs.existsSync(paths.injectedRoot)) {
    fs.rmSync(paths.injectedRoot, { recursive: true, force: true });
  }

  // eslint-disable-next-line no-console
  console.log(
    result.restoredFromBackup
      ? "[BetterFluxer] Uninject complete. Preload restored from backup."
      : "[BetterFluxer] Uninject complete. Injection snippet removed if present."
  );
}

try {
  main();
} catch (error) {
  // eslint-disable-next-line no-console
  console.error("[BetterFluxer] Uninject failed:", error.message);
  process.exit(1);
}
