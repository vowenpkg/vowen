// packages/prim/src/globals.mts
/**
* @file Built-in JavaScript globals the audit tracks. Anything not in this set
*   is treated as a user-defined identifier and skipped. Keep alphabetical so
*   additions are easy to spot. Source of truth: TC39 spec globals
*   (https://tc39.es/ecma262/) plus the WHATWG / Web-platform globals that Node
*   ships (`URL`, `URLSearchParams`, `Buffer`) and the Node-platform `process`
*   global. Only the CALLABLE members of a tracked global are rewritten — the
*   `exported.has(staticPrimordialName(...))` guard in collect-rewrites skips
*   any member without a matching primordial export. For `process` that means
*   method calls (`process.cwd()` → `processCwd()`, `process.nextTick(fn)` →
*   `processNextTick(fn)`) are rewritten, while property reads (`process.env`,
*   `process.argv`) are never visited (the codemod only walks CallExpressions)
*   and stay as-is; use the `processEnv()` / `processArgv()` helpers by hand
*   where tamper-safety on those is wanted.
*/
const TRACKED_GLOBALS = /* @__PURE__ */ new Set([
	"AggregateError",
	"Array",
	"ArrayBuffer",
	"Atomics",
	"BigInt",
	"BigInt64Array",
	"BigUint64Array",
	"Boolean",
	"Buffer",
	"DataView",
	"Date",
	"Error",
	"EvalError",
	"FinalizationRegistry",
	"Float32Array",
	"Float64Array",
	"Function",
	"Int8Array",
	"Int16Array",
	"Int32Array",
	"Intl",
	"JSON",
	"Map",
	"Math",
	"Number",
	"Object",
	"process",
	"Promise",
	"Proxy",
	"RangeError",
	"ReferenceError",
	"Reflect",
	"RegExp",
	"Set",
	"SharedArrayBuffer",
	"String",
	"Symbol",
	"SyntaxError",
	"TypeError",
	"Uint8Array",
	"Uint8ClampedArray",
	"Uint16Array",
	"Uint32Array",
	"URIError",
	"URL",
	"URLSearchParams",
	"WeakMap",
	"WeakRef",
	"WeakSet"
]);
/**
* Method names that are unambiguously prototype methods on a single built-in
* type. Used as a stronger signal than name heuristics.
*
* If a method appears here, a `.method(...)` call on ANY identifier is treated
* as a candidate for that type's primordial — provided the method doesn't also
* appear on other built-ins. Methods that collide across types (e.g. `.has`
* lives on Set, Map, WeakSet, WeakMap, URLSearchParams; `.forEach` lives on
* Array, Map, Set, NodeList, …) are intentionally excluded — they require type
* info we don't have.
*/
const UNAMBIGUOUS_PROTOTYPE_METHODS = /* @__PURE__ */ new Map([
	["charAt", "String"],
	["charCodeAt", "String"],
	["codePointAt", "String"],
	["endsWith", "String"],
	["localeCompare", "String"],
	["matchAll", "String"],
	["padEnd", "String"],
	["padStart", "String"],
	["repeat", "String"],
	["replaceAll", "String"],
	["startsWith", "String"],
	["substring", "String"],
	["toLocaleLowerCase", "String"],
	["toLocaleUpperCase", "String"],
	["toLowerCase", "String"],
	["toUpperCase", "String"],
	["trim", "String"],
	["trimEnd", "String"],
	["trimStart", "String"],
	["copyWithin", "Array"],
	["fill", "Array"],
	["flat", "Array"],
	["flatMap", "Array"],
	["toReversed", "Array"],
	["toSorted", "Array"],
	["unshift", "Array"],
	["toExponential", "Number"],
	["toFixed", "Number"],
	["toPrecision", "Number"],
	["getDate", "Date"],
	["getDay", "Date"],
	["getFullYear", "Date"],
	["getHours", "Date"],
	["getMilliseconds", "Date"],
	["getMinutes", "Date"],
	["getMonth", "Date"],
	["getSeconds", "Date"],
	["getTime", "Date"],
	["getTimezoneOffset", "Date"],
	["getUTCDate", "Date"],
	["getUTCDay", "Date"],
	["getUTCFullYear", "Date"],
	["getUTCHours", "Date"],
	["getUTCMilliseconds", "Date"],
	["getUTCMinutes", "Date"],
	["getUTCMonth", "Date"],
	["getUTCSeconds", "Date"],
	["toDateString", "Date"],
	["toISOString", "Date"],
	["toJSON", "Date"],
	["toLocaleDateString", "Date"],
	["toLocaleTimeString", "Date"],
	["toTimeString", "Date"],
	["toUTCString", "Date"],
	["readUInt8", "Buffer"],
	["readUInt16BE", "Buffer"],
	["readUInt16LE", "Buffer"],
	["readUInt32BE", "Buffer"],
	["readUInt32LE", "Buffer"],
	["readBigUInt64BE", "Buffer"],
	["readBigUInt64LE", "Buffer"],
	["writeUInt8", "Buffer"],
	["writeUInt16BE", "Buffer"],
	["writeUInt16LE", "Buffer"],
	["writeUInt32BE", "Buffer"],
	["writeUInt32LE", "Buffer"],
	["writeBigUInt64BE", "Buffer"],
	["writeBigUInt64LE", "Buffer"]
]);
/**
* Property names we know are static methods on Node built-in modules, NOT
* prototype methods on a builtin type. When the called member name is one of
* these, the type-guess heuristic should skip — the receiver is a module object
* regardless of what its identifier name suggests.
*
* Without this set, `path.isAbsolute(...)` gets classified as
* "String.prototype.isAbsolute" because `path` matches the String hint regex.
* Same for `path.join`, `path.dirname`, etc.
*/
const NODE_MODULE_STATIC_METHODS = /* @__PURE__ */ new Set([
	"access",
	"appendFile",
	"arch",
	"basename",
	"chdir",
	"chmod",
	"chown",
	"close",
	"cpus",
	"cwd",
	"dirname",
	"domainToASCII",
	"domainToUnicode",
	"extname",
	"fileURLToPath",
	"format",
	"fstat",
	"homedir",
	"hostname",
	"isAbsolute",
	"join",
	"lstat",
	"memoryUsage",
	"mkdir",
	"networkInterfaces",
	"normalize",
	"open",
	"pathToFileURL",
	"platform",
	"readdir",
	"readFile",
	"readlink",
	"realpath",
	"relative",
	"release",
	"rename",
	"resolve",
	"rmdir",
	"stat",
	"tmpdir",
	"unlink",
	"urlToHttpOptions",
	"userInfo",
	"writeFile"
]);
/**
* Statics on tracked globals that are known to be data properties or accessors
* — NOT callable functions — and therefore cannot be wrapped as a primordial.
* The audit and codemod skip them so they don't show up as actionable gaps.
*
* Each entry is `<Global>.<member>` joined by a dot. The notes point at the
* spec or platform doc that defines the property (so it's clear this is
* intentional, not an oversight). Entries are sorted alphanumerically.
*
* Error.captureStackTrace V8 method but it MUTATES the target (`err`) in place
* rather than being safely curryable. Wrapping as a primordial would still be
* correct in principle; callers wanting deterministic stack capture usually
* want the realm-anchored Error constructor instead.
* https://v8.dev/docs/stack-trace-api#stack-trace-collection-for-custom-exceptions.
*
* Error.prepareStackTrace V8 setter property; user code assigns a `(err,
* frames) => string` to override the default stack-formatting on `err.stack`
* access. Not standardized — V8 in Node and Chromium only.
* https://v8.dev/docs/stack-trace-api#customizing-stack-traces.
*
* Error.stackTraceLimit V8 number property — the global cap on stack frames
* retained. Setting it from a primordial would have no effect; reading it
* returns the live value.
* https://v8.dev/docs/stack-trace-api#stack-trace-collection-for-custom-exceptions.
*/
const INTENTIONAL_NON_PRIMORDIAL_STATICS = /* @__PURE__ */ new Set([
	"Error.captureStackTrace",
	"Error.prepareStackTrace",
	"Error.stackTraceLimit"
]);
/**
* Static-method calls whose return type narrows based on the literal call site,
* in a way that breaks when the call is rewritten through an aliased variable.
* Specifically: `Symbol.for(literal)` returns `unique symbol`, so `class C {
* [Symbol.for('x')]() {} }` defines a named member; rewriting to
* `SymbolFor('x')` returns plain `symbol`, collapsing the keyed member into the
* unindexed-symbol bucket and making `c[Symbol.for('x')]()` ambiguous against
* any other symbol-keyed method on the class. The audit + codemod skip these
* sites entirely — both reading and writing them through a primordial would
* change the static type.
*/
const TYPE_NARROWING_STATIC_CALLS = /* @__PURE__ */ new Set(["Symbol.for"]);
function ctorPrimordialName(global) {
	return global + "Ctor";
}
/**
* `globalThis` has no index signature, so a name-keyed lookup needs a
* record-shaped view of it.
*/
const GLOBAL_RECORD = globalThis;
const prototypeMethodCache = /* @__PURE__ */ new Map();
function getPrototypeMethods(globalName) {
	let cached = prototypeMethodCache.get(globalName);
	if (cached) return cached;
	const ctor = GLOBAL_RECORD[globalName];
	cached = /* @__PURE__ */ new Set();
	if (ctor && typeof ctor === "function" && ctor.prototype) {
		const names = Object.getOwnPropertyNames(ctor.prototype);
		for (let i = 0, { length } = names; i < length; i++) cached.add(names[i]);
		if (globalName === "Buffer" && typeof globalThis.Uint8Array === "function") {
			const u8names = Object.getOwnPropertyNames(globalThis.Uint8Array.prototype);
			for (let i = 0, { length } = u8names; i < length; i++) cached.add(u8names[i]);
		}
	}
	prototypeMethodCache.set(globalName, cached);
	return cached;
}
/**
* Heuristic: when a method call's receiver isn't a known global AND the method
* name isn't unambiguous, guess what built-in type it is from the identifier
* name. Returns the global name (e.g. `'Array'`) or `undefined` if no guess.
*
* Conservative — only fires on conventional names. False positives are
* acceptable for an audit; they show up as `[guessed: …]` so the reader can
* dismiss them.
*/
function guessReceiverType(name) {
	if (/^(?:ancestors|args|argv|arr|array|children|chunks|cols|deps|elements|entries|errors|events|files|items|jobs|keys|lines|list|matches|messages|nodes|parts|paths|records|requests|responses|results|rows|rows|siblings|specs|tags|tasks|tokens|values|warnings)$/.test(name) || /(?:Array|List|Tuple|Vec)$/.test(name)) return "Array";
	if (/^(?:cmd|code|command|description|ext|filename|hash|header|input|key|label|line|message|msg|name|output|path|prefix|raw|s|sha|slug|source|sourceCode|spec|str|substring|suffix|tag|text|title|url|val|value|version|word)$/.test(name)) return "String";
	if (/^(?:count|day|depth|height|hours|i|idx|index|j|k|len|length|millis|minutes|month|n|num|number|offset|percent|ratio|score|seconds|size|width|year)$/.test(name)) return "Number";
	if (/^(?:created|d|date|deadline|end|expires|modified|now|start|timestamp|updated|when)$/.test(name) || /(?:At|Date|Time)$/.test(name)) return "Date";
	if (/^(?:re|regex|regexp)$/.test(name) || /Re(?:gExp|gex)$/.test(name)) return "RegExp";
	if (/^(?:p|pending|promise)$/.test(name) || name.endsWith("Promise")) return "Promise";
	if (/^(?:buf|buffer|bytes)$/.test(name) || name.endsWith("Buffer")) return "Buffer";
}
/**
* Returns the primordial name for `<global>.prototype.<method>` if the method
* actually exists on the global's prototype. Returns `undefined` when it
* doesn't — prevents fabricating names like `PromisePrototypeLoad` when `p` is
* just a variable named `p` that isn't actually a Promise.
*/
function prototypePrimordialName(global, method) {
	if (!getPrototypeMethods(global).has(method)) return;
	return global + "Prototype" + method[0].toUpperCase() + method.slice(1);
}
/**
* Map a tracked global + property name to the corresponding primordial export
* name in `@vowen/utilities/primordials`.
*/
function staticPrimordialName(global, member) {
	return global + member[0].toUpperCase() + member.slice(1);
}
export { TYPE_NARROWING_STATIC_CALLS as a, guessReceiverType as c, TRACKED_GLOBALS as i, prototypePrimordialName as l, INTENTIONAL_NON_PRIMORDIAL_STATICS as n, UNAMBIGUOUS_PROTOTYPE_METHODS as o, NODE_MODULE_STATIC_METHODS as r, ctorPrimordialName as s, GLOBAL_RECORD as t, staticPrimordialName as u };
