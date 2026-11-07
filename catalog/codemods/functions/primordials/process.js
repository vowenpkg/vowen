// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Safe call-through accessors for the `process` global's methods and
 *   value reads. The `process` object reference is captured once at module load
 *   (immune to a later `globalThis.process = …` reassignment), but each method
 *   is CALLED at access time off that captured object — so `vi.spyOn(process,
 *   'cwd')`, which mutates the same captured object, still intercepts. Binding
 *   the method reference instead (`process.cwd.bind(process)`) would freeze it
 *   and break that test injection point, so we deliberately keep the late call.
 *   Consumers read cwd / platform / env / argv through these instead of
 *   touching `process` directly; enforced Socket-wide by
 *   `primordial-use lint rule`. This is the `process` leaf of the
 *   node-module primordials: where `node/fs` / `node/path` lazy-load a `node:`
 *   module behind a function, this captures the always-present `process` global
 *   and routes its hot reads through one tamper-resistant surface.
 */

// The `process` object captured at module load. A later
// `globalThis.process = tampered` cannot redirect reads that go through this
// reference; a `vi.spyOn(process, 'cwd')` mutates this same object and still
// takes effect because the method is looked up at call time below.
const SafeProcess                 = process

/**
 * The CPU architecture token (`'x64'` / `'arm64'` / …).
 */
function processArch()         {
  return SafeProcess.arch
}

/**
 * The argv array (`[execPath, scriptPath, ...args]`).
 *
 * @example
 *   ;```typescript
 *   const entry = processArgv()[1]
 *   ```
 */
function processArgv()           {
  return SafeProcess.argv
}

/**
 * The current working directory. Call-through to the captured process's `cwd` —
 * late-bound so test spies still intercept.
 *
 * @example
 *   ;```typescript
 *   const dir = processCwd()
 *   ```
 */
function processCwd()         {
  return SafeProcess.cwd()
}

/**
 * Emit a process warning. Call-through so a test spy on `process.emitWarning`
 * still intercepts.
 */
function processEmitWarning(
  ...args                                           
)       {
  SafeProcess.emitWarning(...args)
}

/**
 * The process environment object. Returns the live `process.env` off the
 * captured process (call-through, so a test that swaps `process.env` is seen).
 *
 * @example
 *   ;```typescript
 *   const token = processEnv()['SOCKET_API_TOKEN']
 *   ```
 */
function processEnv()                    {
  return SafeProcess.env
}

/**
 * The absolute path to the Node executable (`process.execPath`).
 */
function processExecPath()         {
  return SafeProcess.execPath
}

/**
 * Schedule a callback on the next tick. Call-through (late-bound).
 */
function processNextTick(
  ...args                                        
)       {
  SafeProcess.nextTick(...args)
}

/**
 * The process id.
 */
function processPid()         {
  return SafeProcess.pid
}

/**
 * The OS platform token (`'darwin'` / `'linux'` / `'win32'` / …).
 *
 * @example
 *   ;```typescript
 *   if (processPlatform() === 'win32') { … }
 *   ```
 */
function processPlatform()                  {
  return SafeProcess.platform
}

/**
 * The standard error stream. Returned off the captured process so a test that
 * spies on `process.stderr.write` still intercepts.
 */
function processStderr()                     {
  return SafeProcess.stderr
}

/**
 * The standard output stream. Returned off the captured process so a test that
 * spies on `process.stdout.write` still intercepts.
 */
function processStdout()                     {
  return SafeProcess.stdout
}

/**
 * The Node version string (`process.version`, e.g. `'v26.2.0'`).
 */
function processVersion()         {
  return SafeProcess.version
}
