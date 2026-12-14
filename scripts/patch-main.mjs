#!/usr/bin/env node
/**
 * One-time patch for the DeepSeek Harness macOS app: add an IPC branch to the
 * Electron main process that bounces the Dock icon on demand.
 *
 * WHY
 * ---
 * The Cordis host that loads DSH plugins runs as a Node-mode child
 * (ELECTRON_RUN_AS_NODE=1, process.type === undefined). It has no Electron
 * `app` object, so a plugin cannot call app.dock.bounce() directly. It DOES own
 * fd 3, an IPC channel to the Electron main process, which owns the Dock tile.
 * This script teaches the main process to recognize a private message and call
 * app.dock there.
 *
 * The replacement is EXACTLY the same byte length as the original code, so all
 * file offsets in the asar header stay valid. This script also updates the
 * app.asar SHA-256 in Info.plist (ElectronAsarIntegrity) and ad-hoc re-signs the
 * app. Everything is reversible from the backups it writes.
 *
 * USAGE (quit DSH first; re-run after every DSH upgrade):
 *   node scripts/patch-main.mjs --check   # inspect only, no changes
 *   node scripts/patch-main.mjs --apply   # patch + hash + re-sign
 *   node scripts/patch-main.mjs --revert  # restore from backups + re-sign
 *
 * Paths can be overridden with DSH_APP_PATH / DSH_APP_ASAR / DSH_INFO_PLIST.
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const APP = process.env.DSH_APP_PATH || '/Applications/DeepSeek Harness.app'
const ASAR = process.env.DSH_APP_ASAR || `${APP}/Contents/Resources/app.asar`
const PLIST = process.env.DSH_INFO_PLIST || `${APP}/Contents/Info.plist`
const ASAR_BAK = `${ASAR}.dock-bounce.bak`
const PLIST_BAK = `${PLIST}.dock-bounce.bak`

// Exact original source (DSH 0.3.0-rc.1, electron main.js, inside
// child.on("message", ...) where host IPC messages arrive).
const ORIGINAL =
  '\t\t\t\tif (record !== void 0 && record.runId === this.runId) try {\n' +
  '\t\t\t\t\tthis.options.onPluginOperation?.(record);\n' +
  '\t\t\t\t} catch (_error) {\n' +
  '\t\t\t\t\tconsole.error("desktop plugin operation diagnostic sink failed");\n' +
  '\t\t\t\t}'

// Patched source. `d` = dock flag, `b` = badge string, `x` = bounce level
// ('critical' | 'informational'). Keeps the original sink when `d` is absent.
const PATCH =
  '\t\t\t\tif(message.d){app.dock?.setBadge(message.b||"");message.x&&app.dock?.bounce(message.x)};' +
  'if(record?.runId===this.runId)try{this.options.onPluginOperation?.(record)}catch{}'

/** Parse the asar JSON header; return { end, header }. */
function parseHeader(data) {
  const idx = data.indexOf(Buffer.from('{"files":'))
  if (idx < 0) throw new Error('asar header not found')
  let depth = 0, end = -1, inStr = false, esc = false
  for (let i = idx; i < data.length; i++) {
    const c = data[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === 0x5c) esc = true
      else if (c === 0x22) inStr = false
    } else {
      if (c === 0x22) inStr = true
      else if (c === 0x7b) depth++
      else if (c === 0x7d && --depth === 0) { end = i + 1; break }
    }
  }
  if (end < 0) throw new Error('unterminated asar header')
  return { end, header: JSON.parse(data.subarray(idx, end).toString('utf8')) }
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' })

function locateMain(data) {
  const { end, header } = parseHeader(data)
  const mj = header.files.lib.files['main.js']
  const off = end + Number(mj.offset || 0)
  return { off, size: mj.size, main: data.subarray(off, off + mj.size).toString('utf8') }
}

function plistHash() {
  return execFileSync('/usr/libexec/PlistBuddy', [
    '-c', 'Print :ElectronAsarIntegrity:Resources/app.asar:hash', PLIST,
  ], { encoding: 'utf8' }).trim()
}

function setPlistHash(hash) {
  execFileSync('/usr/libexec/PlistBuddy', [
    '-c', `Set :ElectronAsarIntegrity:Resources/app.asar:hash ${hash}`, PLIST,
  ], { stdio: 'inherit' })
}

function reSign() {
  run('codesign', ['--force', '--deep', '--sign', '-', APP])
  run('codesign', ['--verify', '--deep', '--strict', APP])
}

function main() {
  const action = process.argv[2] || '--check'
  if (!['--check', '--apply', '--revert'].includes(action)) {
    console.error(`Unknown action: ${action}`)
    process.exit(1)
  }

  if (action === '--revert') {
    if (!existsSync(ASAR_BAK) || !existsSync(PLIST_BAK)) {
      console.error('Backups not found; nothing to revert.')
      process.exit(1)
    }
    copyFileSync(ASAR_BAK, ASAR)
    copyFileSync(PLIST_BAK, PLIST)
    reSign()
    console.log('Reverted app.asar + Info.plist and re-signed. Restart DSH.')
    return
  }

  const data = readFileSync(ASAR)
  const { off, size, main } = locateMain(data)

  if (main.includes('if(message.d){app.dock?.setBadge')) {
    console.log('ALREADY PATCHED.')
    return
  }
  if (!main.includes(ORIGINAL)) {
    console.error('ERROR: original handler text not found; DSH version may differ. Patch manually.')
    process.exit(1)
  }
  if (Buffer.byteLength(PATCH) > Buffer.byteLength(ORIGINAL)) {
    console.error('ERROR: patch longer than original; equal-length replacement impossible.')
    process.exit(1)
  }

  const padded = PATCH + ' '.repeat(Buffer.byteLength(ORIGINAL) - Buffer.byteLength(PATCH))
  const next = main.replace(ORIGINAL, padded)
  if (Buffer.byteLength(next) !== size) throw new Error('main.js size changed')

  const out = Buffer.from(data)
  out.write(next, off, 'utf8')
  const newHash = sha256(out)

  console.log(`current plist hash: ${plistHash()}`)
  console.log(`patched asar hash : ${newHash}`)

  if (action === '--check') {
    console.log('CHECK OK — equal-length patch fits; no files changed.')
    return
  }

  // --apply: back up, write, update hash, re-sign.
  copyFileSync(ASAR, ASAR_BAK)
  copyFileSync(PLIST, PLIST_BAK)
  writeFileSync(ASAR, out)
  setPlistHash(newHash)
  reSign()
  console.log('APPLIED. Backups written beside the originals. Restart DSH.')
}

main()