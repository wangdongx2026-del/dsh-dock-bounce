import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-dock-bounce'

const LOG = join(tmpdir(), 'dsh-dock-bounce.log')
function log(line) {
  if (!process.env.DSH_DOCK_BOUNCE_DEBUG) return
  try { appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`) } catch {}
}

const DEFAULTS = {
  bounceOnApproval: true,
  bounceOnError: true,
  bounceOnIdle: true,
  minTurnMs: 3000,
  // The badge value sent to app.dock.setBadge. Left empty by default:
  // on the development macOS build a glyph badge did not render reliably,
  // while app.dock.bounce() worked. Set to "1" if your build renders badges.
  badge: '',
  selfTest: false,
}

/**
 * The Cordis host is launched by Electron as a Node-mode child
 * (ELECTRON_RUN_AS_NODE=1, process.type === undefined). It has no Electron
 * `app` object, so it cannot call app.dock directly. It *does* own fd 3, an
 * IPC channel back to the Electron main process, which owns the Dock tile.
 *
 * We send a message shaped like the existing "plugin-operation" event (a type
 * the main process accepts without killing the child) with a private `d` flag
 * and a bounce level `x`. The patched main handler recognizes `d` and calls
 * app.dock.bounce(x) on our behalf. See scripts/patch-main.mjs.
 *
 * x: 'critical'      -> keeps bouncing until the user focuses the app
 * x: 'informational' -> one short bounce
 */
function notify(level, cfg) {
  try {
    if (!process.connected || typeof process.send !== 'function') {
      log('NO_IPC process.send unavailable (main-process patch missing?)')
      return
    }
    const msg = { type: 'plugin-operation', d: true, x: level }
    if (cfg.badge) msg.b = String(cfg.badge)
    process.send(msg, (err) => log(`IPC_SEND level=${level} ${err ? 'ERR ' + err.message : 'ok'}`))
  } catch (e) {
    log(`DOCK_ERR ${e.message}`)
  }
}

export async function apply(ctx, configArg = {}) {
  const cfg = { ...DEFAULTS, ...(configArg || {}) }
  log(`APPLY pid=${process.pid} electron=${process.versions?.electron} connected=${process.connected}`)

  if (cfg.selfTest) {
    notify('critical', cfg)
    log('SELF_TEST_SENT')
  }

  const startedAt = new Map()

  // approval/request is a waterfall: observe, then always delegate with next().
  ctx.on('approval/request', (req, next) => {
    try {
      if (cfg.bounceOnApproval) {
        notify('critical', cfg)
        log(`APPROVAL ${String(req.toolName || '').slice(0, 80)}`)
      }
    } catch (e) { log(`APPROVAL_ERR ${e.message}`) }
    return next()
  })

  ctx.on('agent/error', ({ error, turn, step }) => {
    try {
      if (!cfg.bounceOnError) return
      notify('critical', cfg)
      log(`ERROR turn=${turn} step=${step} ${String(error?.message ?? error).slice(0, 100)}`)
    } catch (e) { log(`ERROR_ERR ${e.message}`) }
  })

  ctx.on('agent/status', ({ agent, status }) => {
    try {
      if (status === 'running') {
        // Do NOT clear anything here: every user message flips status to
        // 'running', which would cancel the bounce the instant they look.
        startedAt.set(agent, Date.now())
        return
      }
      const t0 = startedAt.get(agent)
      startedAt.delete(agent)
      if (status === 'idle' && cfg.bounceOnIdle && t0 != null && Date.now() - t0 >= cfg.minTurnMs) {
        notify('critical', cfg)
        log('IDLE done -> critical bounce')
      }
    } catch (e) { log(`STATUS_ERR ${e.message}`) }
  })

  ctx.on('agent/disposed', ({ agent }) => startedAt.delete(agent))
}
