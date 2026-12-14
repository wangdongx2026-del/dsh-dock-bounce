# dsh-dock-bounce

Make the [DeepSeek Harness](https://github.com/DeepSeek-AI/deepseek-harness) (DSH) macOS Dock icon **keep bouncing** when a task finishes, an agent errors, or an approval is requested.

Verified working on **DSH 0.3.0-rc.1 / macOS arm64**. This repository contains two parts:

1. A Cordis plugin (`index.js`) that watches DSH events and asks the main process to bounce the Dock.
2. A one-time Electron main-process patch (`scripts/patch-main.mjs`) that gives the plugin a way to reach `app.dock`, which plugins normally cannot access.

> **About the badge:** macOS badge text (`app.dock.setBadge`) was implemented too, but the glyph did not render on the development machine's Dock, so it is **disabled by default** (`badge: ''`). The continuously bouncing icon is the reliably working, supported feature. You can opt back in with the `badge` config.

## Why a main-process patch is needed

DSH runs plugins in a Cordis host that is launched as a **Node-mode child** (`ELECTRON_RUN_AS_NODE=1`, `process.type === undefined`). That process has no Electron `app` object, so a plugin cannot call `app.dock.bounce()` directly.

The Electron **browser main process** is the parent that owns the Dock tile, and it talks to the child over an IPC channel (fd 3). The plugin child can `process.send(...)` to that parent. We reuse the whitelisted `plugin-operation` IPC message shape and add a private `d` flag; the patched main handler sees `d` and calls `app.dock.bounce()` on the plugin's behalf.

The patch replaces one line of `main.js` with an **exactly equal-length** line (padded with spaces), so no asar file offsets change. The script also updates the `ElectronAsarIntegrity` SHA-256 in `Info.plist` and re-signs the app ad-hoc. It is fully reversible.

## Install

### 1. Patch the Electron main process (one time)

Quit DSH completely first, then:

```bash
cd dsh-dock-bounce
node scripts/patch-main.mjs --check   # verify the patch fits, no changes
node scripts/patch-main.mjs --apply   # patch + hash update + ad-hoc re-sign
```

Then restart DSH. On an upgrade, app.asar and Info.plist are replaced — re-run `--apply`.

To undo: quit DSH, run `node scripts/patch-main.mjs --revert`, restart.

### 2. Install the plugin bundle

```bash
dsh plugin --profile desktop add <this-repo-path>
```

Or, from within DSH, use the plugin manager to install this directory as a bundle.

### 3. Verify

Enable debug logging and watch for `IPC_SEND ... ok`:

```bash
export DSH_DOCK_BOUNCE_DEBUG=1
tail -f /tmp/dsh-dock-bounce.log
```

Finish a task (or trigger an approval). The Dock icon should bounce continuously until you focus the app.

## Configuration

All fields are optional; defaults shown.

| Option | Default | Description |
| --- | --- | --- |
| `bounceOnIdle` | `true` | Bounce when a task transitions to idle (finished). |
| `bounceOnError` | `true` | Bounce on `agent/error`. |
| `bounceOnApproval` | `true` | Bounce on `approval/request`. |
| `minTurnMs` | `3000` | Ignore turns shorter than this (ms) to avoid bouncing on trivial messages. |
| `badge` | `''` | Badge text passed to `app.dock.setBadge`. Empty = no badge. Try `'1'` on builds that render badges. |
| `selfTest` | `false` | Fire one bounce as soon as the plugin loads. |

Configure these via the DSH plugin settings for `dsh-dock-bounce`.

## How it works (event flow)

| DSH event | Action |
| --- | --- |
| `agent/status = running` | record start time; **do not clear anything** (a bounce started earlier must persist) |
| `agent/status = idle` (after `minTurnMs`) | `notify('critical')` → continuous bounce until the app is focused |
| `agent/error` | `notify('critical')` |
| `approval/request` | `notify('critical')`, then `next()` (waterfall preserved) |

`'critical'` bounce keeps going until the user focuses DSH; `'informational'` is a single short bounce.

## Files

- `index.js` — the Cordis plugin.
- `cordis.patch.yml` — bundle registration.
- `scripts/patch-main.mjs` — Electron main-process patcher (`--check` / `--apply` / `--revert`).
- `CHANGELOG.md`, `LICENSE`, `.gitignore`.

## Compatibility & caveats

- macOS only (`app.dock` does not exist on Windows/Linux).
- Tested on DSH 0.3.0-rc.1, macOS arm64. The patch matches a specific `main.js` line — after a DSH upgrade, run `--check` first; if the original line changed, the patcher will refuse and needs a manual update.
- Re-signing is ad-hoc (`codesign -s -`), which keeps Gatekeeper happy for locally built apps but has no Developer ID.
- This project modifies an installed application in place; keep the `.bak` files the patcher creates.

## License

MIT — see [LICENSE](LICENSE).
*** Write File: /Users/wangdx/Documents/deepseek-harness/default-workspace/dsh-dock-bounce/CHANGELOG.md