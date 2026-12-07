![BetterFluxer](https://github.com/RoxyBoxxy/BetterFluxer/blob/main/nw/assets/betterfluxertrans.png?raw=true)

BetterFluxer is a BetterDiscord-style runtime + injector for Fluxer desktop.

Main features:

- Plugin lifecycle (`start`, `stop`, `reload`, enable/disable)
- Safe patching API (`before`, `after`, `instead`, `unpatchAll`)
- Per-plugin persistent storage
- Injected settings UI inside Fluxer settings panel
- Dynamic plugin settings integration (`getSettingsSchema` + `setSettingValue`) with live apply
- Bundled plugins loaded without runtime code generation

Tested with Fluxer desktop `2026.1129.234430-1` on Linux. This build uses a packed `resources/app.asar` and loads its main window from `dist/preload/index.cjs`.

## Linux install and injection

Install Node.js and npm, then install BetterFluxer's dependencies:

```bash
git clone https://github.com/isaacm0880/BetterFluxer.git
cd BetterFluxer
git switch fluxer-asar-support
npm ci
```

Close Fluxer before injection. For a pacman-managed install at `/usr/lib/fluxer`, make a writable copy and inject that copy:

```bash
mkdir -p "$HOME/.local/opt/fluxer-betterfluxer"
cp -a /usr/lib/fluxer/. "$HOME/.local/opt/fluxer-betterfluxer/"
npm run inject -- --app-path="$HOME/.local/opt/fluxer-betterfluxer"
"$HOME/.local/opt/fluxer-betterfluxer/fluxer"
```

To remove BetterFluxer, close the copied client and restore its original archive:

```bash
npm run uninject -- --app-path="$HOME/.local/opt/fluxer-betterfluxer"
```

Packed injection backs up `resources/app.asar` as `resources/app.asar.betterfluxer.bak`, preserves the archive's unpacked entries, and patches only the main window preload. Reinjecting uses that original backup. Older Fluxer installs with an unpacked preload remain supported; their preload is backed up as `index.js.betterfluxer.bak`.

## Local bridge and RPC status

Start the bridge from this checkout in a separate terminal:

```bash
npm run bridge:start
```

On Linux, `npm run bridge:install` installs a per-user autostart entry. The bridge listens on `127.0.0.1:21864` and writes its token to `~/.config/BetterFluxer/data/bridge-token.txt`. In Fluxer, open BetterFluxer settings for **Discord RPC Emu**, enable the local bridge and status sync, and enter that token and port `21864`. Start the bridge before an RPC app such as Playden so it can capture the app's `discord-ipc-*` connection.

Fluxer `2026.1129.234430-1` does not expose a native rich activity card publishing path for this integration. DiscordRPCEmu publishes RPC as a Fluxer custom status (`🎮 Codex · Running wild — burning all those tokens`) and restores the previous custom status when RPC clears or its sender disconnects. A temporary bridge request failure leaves the current status in place. RPC artwork and timestamps are retained in the captured activity, but do not appear in the custom status.

Fluxer's preload disallows runtime code generation. Bundled plugins are compiled into callable factories during injection; store-downloaded and manually installed plugins cannot run on this build. Add a plugin to the bundled plugin sources and reinject instead.

Docs index: [`docs/README.md`](./docs/README.md)

## Development

Install and test:

```bash
npm install
npm test
```

Run injector GUI (NW.js):

```bash
npm start
```

## Build

Build injector packages:

```bash
npm run dist:win
npm run dist:win:onefile
npm run dist:linux
```

Bridge builds:

```bash
npm run dist:bridge:win
npm run dist:bridge:msi
npm run dist:bridge:linux
```

## Inject / Uninject (CLI)

Inject:

```bash
npm run inject
```

Inject specific app/version:

```bash
npm run inject -- --version=0.0.8
npm run inject -- --app-path="C:\Users\<USERNAME>\AppData\Local\fluxer_app\app-0.0.8"
```

Dry run:

```bash
npm run inject -- --app-path=".\app_do_not_edit" --dry-run
```

Uninject:

```bash
npm run uninject -- --app-path="C:\Users\<USERNAME>\AppData\Local\fluxer_app\app-0.0.8"
```

Default install roots auto-detected by OS:

- Windows: `%USERPROFILE%\AppData\Local\fluxer_app`
- Linux: `~/.fluxer/fluxer`, `$XDG_DATA_HOME/fluxer_app`, `$XDG_CONFIG_HOME/fluxer_app`, `~/.config/Fluxer`
- macOS: `~/Library/Application Support/fluxer_app`

## What injection modifies

- Packed layout: `resources/app.asar/dist/preload/index.cjs`, with `resources/app.asar.betterfluxer.bak` holding the original archive.
- Older unpacked layout: `resources/app.asar.unpacked/src-electron/dist/preload/index.js`, backed up as `index.js.betterfluxer.bak`, plus `resources/app.asar.unpacked/betterfluxer/`.

## Repo layout

- `nw/`: Injector GUI app (NW.js)
- `bridge-nw/`: Bridge app and local bridge script
- `scripts/lib/fluxer-injector-utils.js`: Core patch/inject logic
- `src/`: Runtime core used by injected BetterFluxer
- `MyPlugins/`, `plugins/`, and/or `nw/plugins/`: Plugin sources loaded by injector/runtime
