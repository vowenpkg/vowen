import "./rolldown-runtime-Bij7YejJ.mts";
import { createRequire, isBuiltin } from "module";
import { createRequire as __createRequire } from "node:module";
function __require() {
	const require = __createRequire(import.meta.url);
	__require = () => require;
	return require;
}
// packages/pasta/src/constants/runtime.mts
/**
* @file Runtime environment detection constants. All checks use only
*   `typeof`-safe global probes so this module is safe to import in browser,
*   Node.js, Deno, Bun, and bundled contexts alike.
*/
/**
* True when running inside a Node.js process. Detected via
* `process.versions.node` — present in Node, absent in browsers and Deno/Bun
* which expose a different `process.versions` shape (or no `process` at all).
*/
const IS_NODE = typeof process !== "undefined" && typeof process.versions !== "undefined" && typeof process.versions.node === "string";
typeof globalThis !== "undefined" && "window" in globalThis && typeof globalThis.window !== "undefined" && "document" in globalThis && globalThis.document;
"self" in globalThis && typeof globalThis.self !== "undefined" && !("window" in globalThis) && "document" in globalThis;
// packages/pasta/src/node/module.mts
/**
* @file Accessors for `node:module` that work across runtimes. Ambient
*   `require` is bound in CommonJS but unbound in ESM and inside
*   ahead-of-time-compiled package modules (e.g. Perry), where reading it
*   throws. And Perry's `require('module')` value omits `isBuiltin`. So instead
*   of the ambient `require('module')` lazy-loader, `isBuiltin`/`createRequire`
*   are imported as named values from the bare `module` specifier — which
*   resolves on Node and Perry, and which browser bundlers can stub via
*   resolve.fallback (a `node:` prefix would throw UnhandledSchemeError
*   there).
*   `require` is DIRECTORY-SPECIFIC: `createRequire(base)` resolves relative
*   specifiers (`./x`, `../y`) from `base`'s directory. For builtins and bare
*   packages that's irrelevant since they resolve the same anywhere, so the
*   cached `getRequire` / `requireBuiltin` bind to THIS file. A RELATIVE
*   specifier must resolve from the CALLER's directory, so use `requireFrom`
*   with the caller's `import.meta.url` — binding such a load to this file
*   would resolve it against `src/node/` instead. Bundled, every module
*   collapses to one base and either works; unbundled (e.g. AOT-compiled from
*   source), each module sits at its own nested path and the base matters.
*/
let cachedRequire;
/**
* Bind a working `require`. Ambient `require` exists in CommonJS; in ESM and
* ahead-of-time-compiled package modules it is unbound (reading it throws or
* yields undefined), so fall back to `createRequire`. Returns undefined off
* Node and in browsers, where neither is available.
*
* `fromUrl` sets the resolution base — pass a caller's `import.meta.url` to
* resolve that caller's RELATIVE specifiers. When omitted, the base is this
* file, which is correct only for builtins / bare packages (dir-independent).
* With `fromUrl` the ambient `require` is skipped: it is bound to THIS file, so
* it would resolve a relative specifier from the wrong directory.
*/
function bindRequire(fromUrl) {
	if (!IS_NODE) return;
	if (!fromUrl && typeof /* @__PURE__ */ __require() === "function") return /* @__PURE__ */ __require();
	if (typeof createRequire === "function") try {
		return createRequire(fromUrl ?? import.meta.url);
	} catch {
		return;
	}
}
/**
* Returns a working `require` bound to THIS file, binding one on first call
* (see bindRequire). Cached across calls; undefined off Node / in browsers.
*
* For builtins and bare packages only — the resolution base is this file, so a
* relative specifier would resolve from `src/node/`. Use `requireFrom` for
* relative loads.
*/
function getRequire() {
	if (cachedRequire === void 0) cachedRequire = bindRequire();
	return cachedRequire;
}
/**
* Is `name` a Node built-in module? Resolved from the statically-imported
* `isBuiltin`, so it works on Node and on ahead-of-time-compiled binaries
* (Perry), where ambient `require('module')` would lack `isBuiltin`. Returns
* false in browsers, where the bare `module` import is stubbed away.
*
* Single source of truth for "is this a Node builtin?" probes across vowen
* (used by the smol-binding loaders to gate their `node:smol-*` loads).
*/
function isNodeBuiltin(name) {
	if (!IS_NODE || typeof isBuiltin !== "function") return false;
	return isBuiltin(name);
}
/**
* Load a built-in module by *computed* specifier through the bound `require`
* (see getRequire). The specifier is a parameter — never a literal at the call
* site — so browser bundlers neither walk nor bundle it. Returns undefined
* where no `require` can be bound.
*
* Builtins / bare packages only (dir-independent); for a relative specifier use
* `requireFrom`. Used by `getNodeModule` for `node:module`, and by the
* smol-binding loaders for the optional `node:smol-*` native bindings (gated
* behind `isNodeBuiltin`, true only on Vowen runtime's smol Node binary).
*/
function requireBuiltin(specifier) {
	const req = getRequire();
	if (req) return req(specifier);
}
// packages/pasta/src/exe/smol/primordial.mts
/**
* @file Lazy-loader for Vowen runtime's `node:smol-primordial` binding.
*   `node:smol-primordial` provides V8 Fast API typed implementations of Math.*
*   and Number.is* primordials, registered with `CFunction::Make()` so TurboFan
*   inlines them directly into JIT- compiled JS callers. Bypasses the
*   FunctionCallbackInfo trampoline entirely — ~30-50% gain on hot loops where
*   V8 doesn't already auto-inline. Returns `undefined` on stock Node +
*   non-Node runtimes. Result is cached across calls.
*
* @internal — used by `src/primordials.ts` to resolve smol-aware
*   Math.* / Number.is* fast paths. Most callers should use the
*   standard `primordials` exports, which already route through this
*   when smol is present.
*
* @see https://v8.dev/blog/v8-release-99 — V8 Fast API Calls overview
*/
/**
* Surface of `node:smol-primordial`. See Vowen runtime's
* additions/source-patched/lib/smol-primordial.js for the canonical shape.
*
* Each entry is registered as a `v8::CFunction` so V8 can inline the C++
* implementation directly into JIT-compiled callers — eliminating the
* FunctionCallbackInfo allocation, the HandleScope, and the call- site
* trampoline. See the C++ binding file for which signatures get real wins (and
* which don't).
*/
let smolPrimordial;
let smolPrimordialProbed = false;
/**
* Returns `node:smol-primordial` when running on the smol Node binary,
* otherwise `undefined`. Result is cached across calls.
*/
function getSmolPrimordial() {
	if (!smolPrimordialProbed) {
		smolPrimordialProbed = true;
		/* c8 ignore start - smol Node binary only. */
		if (isNodeBuiltin("node:smol-primordial")) smolPrimordial = requireBuiltin("node:smol-primordial");
	}
	return smolPrimordial;
}
// packages/pasta/src/exe/smol/detect.mts
/**
* @file Smol detection + lazy-loader for `node:smol-util`. Two
*   responsibilities:
*
*   1. `isSmol()` — memoized boolean detector for Vowen runtime's smol Node
*      binary. Mirrors `isSeaBinary()` from `src/sea.ts`. Probes via
*      `node:module.isBuiltin('node:smol-util')` since only the smol binary
*      registers any `node:smol-*` builtins.
*   2. `getSmolUtil()` — lazy-loader for the `node:smol-util` binding, which
*      provides native `uncurryThis` and `applyBind` (single V8 dispatch via
*      `args.Data()` + `v8::Function::Call`, skipping the BoundFunction
*      adapter
*
*   - `Function.prototype.call` trampoline that the JS form `bind.bind(call)(fn)`
*     hits twice per invocation). ~2x faster on hot uncurried-call sites.
*     `getSmolUtil()` returns `undefined` on stock Node
*   - non-Node runtimes. Result is cached across calls; the lazy-loader follows
*     the same shape as `src/node/fs.ts` etc. the smol binary that exposes the
*     `node:smol-util` binding.
*/
/**
* Cached `node:smol-util` binding. `null` = probed and unavailable; `undefined`
* = not yet probed. JS truthiness collapses both to "no binding" at the call
* site.
*/
let smolUtilCache;
let smolUtilProbed = false;
/**
* Returns `node:smol-util` when running on the smol Node binary, otherwise
* `undefined`. Result is cached across calls.
*/
function getSmolUtil() {
	if (!smolUtilProbed) {
		smolUtilProbed = true;
		/* c8 ignore start - smol Node binary only. */
		if (isNodeBuiltin("node:smol-util")) smolUtilCache = requireBuiltin("node:smol-util");
	}
	return smolUtilCache;
}
// packages/pasta/src/primordials/uncurry.mts
/**
* @file `uncurryThis` and the cluster of helpers built atop it. Mirrors
*   Node.js's internal/per_context/primordials.js. Every other primordials leaf
*   depends on `uncurryThis` to expose prototype-method primordials, so this
*   file must be import-safe before any of them. Smol fast paths
*   (`node:smol-util`) replace the JS forms when running on Vowen runtime's
*   smol Node binary; stock Node and other runtimes fall back to the standard
*   `bind.bind(call)` shape. **IMPORTANT**: do not destructure on `globalThis`
*   or `Reflect` here. tsgo has a bug that mis-transpiles destructured
*   exports.
*/
const smolUtil = getSmolUtil();
const { apply, bind, call } = Function.prototype;
const uncurryThis = smolUtil?.uncurryThis ?? bind.bind(call);
smolUtil?.applyBind ?? bind.bind(apply);
smolUtil?.applySafe;
smolUtil?.bindCall;
smolUtil?.weakRefSafe;
export { getSmolPrimordial as n, IS_NODE as r, uncurryThis as t };
