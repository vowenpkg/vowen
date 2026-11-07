// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Safe references to `Error` and its subclass constructors, plus V8's
 *   stack-trace API. `Error.isError` is ES2025; `captureStackTrace` /
 *   `prepareStackTrace` / `stackTraceLimit` are V8 extensions absent on
 *   JavaScriptCore and SpiderMonkey. Each is typed `Function | undefined` so
 *   non-V8 importers stay safe.
 */

const ErrorCtor                   = Error
// Error subclasses commonly thrown in validation paths.
const AggregateErrorCtor                            = AggregateError
const EvalErrorCtor                       = EvalError
const RangeErrorCtor                        = RangeError
const ReferenceErrorCtor                            = ReferenceError
const SyntaxErrorCtor                         = SyntaxError
const TypeErrorCtor                       = TypeError
const URIErrorCtor                      = URIError

// ─── Error (static) ────────────────────────────────────────────────────
// `Error.isError` is ES2025 (Node 22.18+). Older Node falls back to
// `instanceof Error` via the polyfill in src/errors.ts. The primordial
// reference is typed `Function | undefined` so callers in older
// environments don't crash at import time.
const ErrorIsError                                                   = (
  Error                                                          
).isError

// V8-specific stack trace API. See https://v8.dev/docs/stack-trace-api.
// These are present on V8 in Node, Chromium, and Deno but not in
// JavaScriptCore / SpiderMonkey, so each is typed `| undefined` to keep
// non-V8 importers safe.

// `Error.captureStackTrace(targetObject, constructorOpt?)` — attaches a
// `.stack` property to `targetObject`. Captured at load time so callers
// can't intercept by overwriting the global later.
const ErrorCaptureStackTrace 
                                                                           
              = (
  Error     
                       
                                                                               
                 
   
).captureStackTrace

// `Error.prepareStackTrace` — invoked by V8 when `error.stack` is first
// read. Captured at load time so we have the engine default even if
// user code later overwrites it (some libraries clobber this for
// source-map remapping). Setter not exposed — assigning to the
// primordial wouldn't affect V8's lookup, which always reads
// `Error.prepareStackTrace` fresh.
const ErrorPrepareStackTrace 
                                                                        
              = (
  Error     
                       
                                                                            
                 
   
).prepareStackTrace

// `Error.stackTraceLimit` — max frames V8 captures per stack. May be a
// data property, as it is today on Node, or an accessor under some
// bundler shims.
// Returning a function avoids capturing a stale snapshot — callers that
// need the live value invoke `ErrorStackTraceLimit()` and get whatever
// V8 currently reports.
//
// `__lookupGetter__` is "annex B legacy" but supported in V8 / SpiderMonkey
// / JavaScriptCore. We probe it once at load time and fall back to
// reading the data property if no accessor exists.
const stackTraceLimitGetter                             = (() => {
  const getter = (
    Error                
                                                                    
     
  ).__lookupGetter__?.('stackTraceLimit')
  // V8 always exposes __lookupGetter__ for Error.stackTraceLimit.
  /* c8 ignore start */
  if (typeof getter === 'function') {
    return () => getter.call(Error)
  }
  return undefined
  /* c8 ignore stop */
})()
function ErrorStackTraceLimit()                     {
  // stackTraceLimitGetter is always set on V8.
  /* c8 ignore start - non-V8 fallback path unreachable under test */
  if (stackTraceLimitGetter) {
    return stackTraceLimitGetter()
  }
  return (Error                                            ).stackTraceLimit
  /* c8 ignore stop */
}
