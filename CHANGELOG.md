# Changelog

All notable changes to this project are documented here.

## 1.0.0 (2026-12-14)

### Added
- Continuous macOS Dock bounce (`bounce('critical')`) via a one-time, equal-length Electron main-process IPC patch.
- Bounce triggers: task finished (`agent/status` → idle), `agent/error`, and `approval/request`.
- `scripts/patch-main.mjs` with `--check` / `--apply` / `--revert`: equal-length asar patch, `ElectronAsarIntegrity` hash update, ad-hoc re-sign, and backups.
- Optional badge support (`badge` config), disabled by default because it does not render on all macOS versions.
- `selfTest` config to fire a bounce immediately on load for verification.
- Debug logging gated behind `DSH_DOCK_BOUNCE_DEBUG`.

### Notes
- Implemented against DSH 0.3.0-rc.1 on macOS arm64.
- Badge rendering was unreliable on the development machine and dropped from the default path; continuous bounce is the verified, supported behavior.
- Re-apply the main-process patch after every DSH upgrade.
*** End Patch