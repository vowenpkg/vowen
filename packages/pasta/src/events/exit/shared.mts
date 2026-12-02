// MIT licensed. See LICENSE in the generated library.
import __vowenBuiltin0 from 'node:events'
/**
 * @file Private internals for `events/exit/*` modules — the shared
 *   module-singleton state plus the lazy accessors that read and mutate it.
 *   Owns the emitter, signal list, and `loaded` flag. `lifecycle`
 *   (load/unload/getSignalListeners) and `intercept`
 *   (processEmit/processReallyExit) share state through this leaf. Inlined
 *   signal-exit: https://socket.dev/npm/package/signal-exit/overview/4.1.0 ISC
 *   License — Copyright (c) 2015-2023 Benjamin Coe, Isaac Z. Schlueter, and
 *   Contributors.
 */

// This is not the set of all possible signals.
//
// It IS, however, the set of all signals that trigger
// an exit on either Linux or BSD systems. Linux is a
// superset of the signal names supported on BSD, and
// the unknown signals just fail to register, so we can
// catch that easily enough.
//
// Don't bother with SIGKILL. It's uncatchable, which
// means that we can't fire any callbacks anyway.
//
// If a user does happen to register a handler on a non-
// fatal signal like SIGWINCH or something, and then
// exit, it'll end up firing `process.emit('exit')`, so
// the handler will be fired anyway.
//
// SIGBUS, SIGFPE, SIGSEGV and SIGILL, when not raised
// artificially, inherently leave the process in a
// state from which it is not safe to try and enter JS
// listeners.

export const globalProcess = globalThis.process

// Explicit annotation: the inferred type names node:process's unexported
// ProcessEventMap, which breaks declaration emit (TS4023).
export const originalProcessEmit = globalProcess?.emit
export const platform = globalProcess?.platform ?? ''
export const originalProcessReallyExit = globalProcess?.reallyExit

export const WIN32 = platform === 'win32'

let events
let emitter
let loaded = false
let signals

/* c8 ignore start - Only called from signal-listener body and
   processEmit/processReallyExit interceptors, all of which are
   c8-ignored. Cannot be reached from the test runner. */
// Rationale: published leaf API; the module path carries the domain
export function emit(event, code, signal) {
  const sigEmitter = getEmitter()
  if (sigEmitter.emitted?.[event]) {
    return
  }
  if (sigEmitter.emitted) {
    sigEmitter.emitted[event] = true
  }
  sigEmitter.emit(event, code, signal)
}
/* c8 ignore stop */

export function getEmitter() {
  // Lazy-init second-call branch; module-singleton. The pre-existing
  // emitter and infinite-listeners-already-enabled branches fire only
  // when another copy of signal-exit is loaded in the same process.
  /* c8 ignore start - cross-copy signal-exit init, unreachable from test runner */
  if (emitter === undefined) {
    if (globalProcess?.__signal_exit_emitter__) {
      emitter = globalProcess.__signal_exit_emitter__
    } else if (globalProcess) {
      const EventEmitterClass = getEvents().EventEmitter
      emitter = globalProcess.__signal_exit_emitter__ = new EventEmitterClass()
      emitter.count = 0
      emitter.emitted = { __proto__: null }
    }
    // Because this emitter is a global, we have to check to see if a
    // previous version of this library failed to enable infinite listeners.
    if (emitter && !emitter.infinite) {
      emitter.setMaxListeners(Number.POSITIVE_INFINITY)
      emitter.infinite = true
    }
  }
  /* c8 ignore stop */
  return emitter
}

export function getEvents() {
  // Lazy-init second-call branch; module-singleton.
  /* c8 ignore start - lazy require, second-call branch unreachable from test runner */
  if (events === undefined) {
    // Use non-'node:' prefixed require to avoid Webpack errors.

    events = /*@__PURE__*/ __vowenBuiltin0
  }
  /* c8 ignore stop */
  return events
}

/**
 * Get the cached signal list. Triggers lazy init on first call; after `load()`
 * runs it returns the filtered subset of successfully registered signals
 * instead of the full default list.
 */
export function getSignals() {
  if (signals === undefined) {
    signals = ['SIGABRT', 'SIGALRM', 'SIGHUP', 'SIGINT', 'SIGTERM']
    // WIN32-only branch tested on Windows runners; Linux branch on
    // Linux runners. Each runs on its target platform only.
    /* c8 ignore start - platform-specific signal lists run only on their target OS */
    if (!WIN32) {
      signals.push(
        'SIGVTALRM',
        'SIGXCPU',
        'SIGXFSZ',
        'SIGUSR2',
        'SIGTRAP',
        'SIGSYS',
        'SIGQUIT',
        'SIGIOT',
      )
    }
    if (platform === 'linux') {
      signals.push('SIGIO', 'SIGPOLL', 'SIGPWR', 'SIGSTKFLT', 'SIGUNUSED')
    }
    /* c8 ignore stop */
  }
  return signals
}

/**
 * Read the loaded flag from a sibling leaf (lifecycle / on-exit).
 *
 * @private
 */
export function isLoaded() {
  return loaded
}

/**
 * Set the `loaded` flag from a sibling leaf (load / unload).
 *
 * @private
 */
export function setLoaded(value) {
  loaded = value
}

/**
 * Replace the cached signal list (used by `load()`'s filter step).
 *
 * @private
 */
export function setSignals(value) {
  signals = value
}
