// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Browser-safe `Logger` implementation — mirrors the public `success` /
 *   `fail` / `warn` / `error` / `info` / `log` surface of the Node `Logger`
 *   (see `./node`) but backed by the global `console` so it works in Chrome MV3
 *   service workers, content scripts, popups, and any other browser context
 *   without `node:process` / `node:console` / fs. Consumers should import
 *   `Logger` from `./logger` (auto-routed by the package.json `browser`
 *   condition) or `./default` for the singleton. `./browser` is the
 *   explicit-platform name; useful for tests pinning to one implementation.
 */

const SYM_SUCCESS = '✓' // Rationale: canonical logger owner
const SYM_FAIL = '✕' // Rationale: canonical logger owner
const SYM_WARN = '⚠' // Rationale: canonical logger owner
const SYM_INFO = 'ⓘ' // Rationale: canonical logger owner

class Logger {
  log(message         , ...args           )       {
    console.log(message, ...args) // Rationale: canonical logger owner
    return this
  }

  info(message         , ...args           )       {
    console.log(SYM_INFO, message, ...args) // Rationale: canonical logger owner
    return this
  }

  warn(message         , ...args           )       {
    console.warn(SYM_WARN, message, ...args) // Rationale: canonical logger owner
    return this
  }

  error(message         , ...args           )       {
    console.error(SYM_FAIL, message, ...args) // Rationale: canonical logger owner
    return this
  }

  success(message         , ...args           )       {
    console.log(SYM_SUCCESS, message, ...args) // Rationale: canonical logger owner
    return this
  }

  fail(message         , ...args           )       {
    return this.error(message, ...args)
  }
}

let sharedLogger                    

/**
 * The shared browser `Logger` singleton, mirroring `./default` on the Node
 * side.
 *
 * It lives here so the two leaves expose the SAME surface. Without it,
 * `./logger/default` cannot be given a `browser` condition pointing at this
 * file: `./default` exports `getDefaultLogger()` and this module would export
 * only the class, so a consumer's `import { getDefaultLogger }` would resolve
 * to a module without it - and only in a browser bundle, where it is hardest
 * to notice.
 *
 * Built lazily for the same reason as the Node twin: importing during a
 * service-worker cold start should not touch `globalThis.console` yet.
 */
function getDefaultLogger()         {
  if (sharedLogger === undefined) {
    sharedLogger = new Logger()
  }
  return sharedLogger
}
