import __vowenBuiltin0 from "node:os";
import { n as getSmolPrimordial, r as IS_NODE, t as uncurryThis } from "./uncurry-CpchMyQJ.mts";
import __vowenBuiltin0$1 from "node:fs";
import __vowenBuiltin0$2 from "node:url";
// packages/pasta/src/node/os.mts
/**
* @file Early-snapshot accessor for `node:os`. See `node/fs.ts` for the shared
*   rationale: the `require` runs at module load behind the runtime `IS_NODE`
*   guard (false in browsers → never executes there), giving a load-time
*   snapshot in Node while staying browser-safe. `getNodeOs()` returns the
*   module object for a late, spy-able method lookup; the frozen `Os<Method>`
*   snapshots below are the tamper-proof hot-path twin. They carry the
*   capitalized primordial spelling because that is what they are: a frozen
*   reference to a built-in method, same contract as `StringPrototypeCharAt`.
*/
const nodeOs = IS_NODE ? __vowenBuiltin0 : void 0;
function getNodeOs() {
	return nodeOs;
}
nodeOs?.arch;
nodeOs?.homedir;
nodeOs?.platform;
nodeOs?.tmpdir;
// packages/pasta/src/node/fs.mts
/**
* @file Early-snapshot accessor for `node:fs`. The `require('fs')` runs at
*   module load, but ONLY inside the `IS_NODE` runtime guard — in a browser
*   `IS_NODE` is `false`, so the require branch never executes (bundlers mark
*   `node:` builtins external, so the call survives in the output but is
*   unreachable at runtime). In Node the module is captured at load: a
*   primordial-style snapshot, so a later tamper of the `node:fs` cache entry
*   can't redirect what we already hold. `getNodeFs()` returns the captured
*   reference; the `/*@__PURE__*\/` lets a Node-targeted minifier strip the
*   capture when `getNodeFs` is unused. Was a lazy first-call loader; the
*   eager-but-guarded form keeps the browser-safe behavior while gaining the
*   load-time snapshot. Two surfaces: `getNodeFs()` returns the module object
*   with LATE method lookup (spy-able — the test injection point); the
*   `Fs<Method>` consts (`FsExistsSync`, `FsReadFileSync`, …) are method
*   references FROZEN at load, tamper-proof against a method swap but not
*   spy-able, for Socket's hot fs calls. Both stay browser-safe behind IS_NODE
*   \+ `/*@__PURE__*\/`.
*/
const nodeFs = IS_NODE ? __vowenBuiltin0$1 : void 0;
nodeFs?.accessSync;
nodeFs?.existsSync;
nodeFs?.mkdirSync;
nodeFs?.readFileSync;
nodeFs?.realpathSync;
nodeFs?.statSync;
nodeFs?.writeFileSync;
// packages/pasta/src/constants/platform.mts
/**
* @file Platform detection and OS-specific constants.
*/
let memoizedOs;
/**
* Get the current OS (memoized), e.g. `darwin`, `linux`, `win32` — the raw
* `process.platform` value.
*/
function getOs() {
	if (memoizedOs === void 0) memoizedOs = getNodeOs().platform();
	return memoizedOs;
}
getOs();
const WIN32 = getOs() === "win32";
/**
* Returns whether the current platform is Windows. Callable predicate backed
* by the module-load memo, so tests can mock the module.
*
* @returns `true` on win32, `false` otherwise
*/
function isWin32() {
	return WIN32;
}
typeof process !== "undefined" && typeof process.argv[2] === "string" && process.argv[2].startsWith("chrome-extension://");
// packages/pasta/src/primordials/string.mts
/**
* @file Safe references to `String` static methods and prototype methods.
*   `StringPrototypeCharCodeAt` prefers the smol Fast API binding for ASCII
*   inputs, which reduces to a single byte load, and translates the `-1` Fast
*   API sentinel back to `NaN` to preserve spec parity. Two-byte strings fall
*   back to the uncurried `String.prototype.charCodeAt`.
*
*   ## Fast API surface — and why it's small
*
*   Mirrors the design rationale from Vowen runtime's `primordial_binding.cc`
*   (lines 41-72). The smol Fast API exposes exactly one string op
*   (`stringCharCodeAt`) because that's the one shape where the C++ trampoline
*   genuinely beats V8's existing hot path: a single ASCII byte load, no
*   encoding dispatch, no HandleScope, returns a primitive. String **searches**
*   (`startsWith` / `endsWith` / `includes` / `indexOf` / `lastIndexOf`) are
*   intentionally NOT exposed. V8's existing hot path dispatches on encoding
*   and runs native SIMD memcmp — a Fast API binding would add overhead without
*   winning. Same for `Map.has` / `Set.has` / `Array.includes`. Fast API also
*   has a hard constraint: a fast-path function cannot return a new V8 object —
*   only primitives, Local<Value/Object/Array>, or FastOneByteString. That
*   rules out anything that produces a new string (`slice`, `substring`,
*   `toUpperCase`, `concat`, `repeat`, `padStart`/`padEnd`, formatted-number)
*   from ever being a Fast API win on the return path. Net: the current surface
*   is approximately the ceiling. Adding more Fast API string ops without a
*   flamegraph showing the cost is a regression risk, not a perf win. See
*   `Vowen runtime/packages/node-smol-builder/additions/source-patched/`
*   `src/socketsecurity/primordial/primordial_binding.cc:41-72` for the
*   canonical design statement.
*/
const smolPrimordial = getSmolPrimordial();
uncurryThis(String.prototype.at);
const StringPrototypeCharAt = uncurryThis(String.prototype.charAt);
const smolCharCodeAt = smolPrimordial?.stringCharCodeAt;
/* c8 ignore start - the smol Fast API binding ships only on Vowen runtime's smol Node binary, so this body cannot run under the stock-Node runner */
function smolStringCharCodeAt(s, i) {
	const code = smolCharCodeAt(s, i);
	return code === -1 ? NaN : code;
}
/* c8 ignore stop */
const StringPrototypeCharCodeAt = smolCharCodeAt ? smolStringCharCodeAt : uncurryThis(String.prototype.charCodeAt);
uncurryThis(String.prototype.codePointAt);
uncurryThis(String.prototype.concat);
uncurryThis(String.prototype.endsWith);
uncurryThis(String.prototype.includes);
uncurryThis(String.prototype.indexOf);
smolPrimordial?.stringIsWellFormed ?? uncurryThis(String.prototype.isWellFormed);
uncurryThis(String.prototype.lastIndexOf);
uncurryThis(String.prototype.localeCompare);
uncurryThis(String.prototype.match);
uncurryThis(String.prototype.matchAll);
uncurryThis(String.prototype.normalize);
uncurryThis(String.prototype.padEnd);
uncurryThis(String.prototype.padStart);
uncurryThis(String.prototype.repeat);
uncurryThis(String.prototype.replace);
uncurryThis(String.prototype.replaceAll);
uncurryThis(String.prototype.search);
const StringPrototypeSlice = uncurryThis(String.prototype.slice);
uncurryThis(String.prototype.split);
const StringPrototypeStartsWith = uncurryThis(String.prototype.startsWith);
uncurryThis(String.prototype.substring);
uncurryThis(String.prototype.toLocaleLowerCase);
uncurryThis(String.prototype.toLocaleUpperCase);
uncurryThis(String.prototype.toLowerCase);
uncurryThis(String.prototype.toString);
uncurryThis(String.prototype.toUpperCase);
uncurryThis(String.prototype.toWellFormed);
uncurryThis(String.prototype.trim);
uncurryThis(String.prototype.trimEnd);
uncurryThis(String.prototype.trimStart);
uncurryThis(String.prototype.valueOf);
// packages/pasta/src/node/url.mts
/**
* @file Lazy-loader for `node:url`. See `node/fs.ts` for the design rationale
*   shared across all `node/*.ts` lazy-loaders.
*/
let cachedUrl;
/**
* @unused No internal or Socket consumers; exercised only by its unit tests.
*/
function getNodeUrl() {
	if (!IS_NODE) return;
	return cachedUrl ??= __vowenBuiltin0$2;
}
// packages/pasta/src/primordials/buffer.mts
/**
* @file Safe references to Node's `Buffer` global. `Buffer` is a Node-only
*   global; in browsers and in Deno without a compatibility shim the captured
*   references are `undefined`. Cross- env consumers must null-check before
*   calling.
*/
const BufferCtor = globalThis.Buffer;
BufferCtor?.alloc;
BufferCtor?.allocUnsafe;
BufferCtor?.allocUnsafeSlow;
BufferCtor?.byteLength;
BufferCtor?.concat;
BufferCtor?.from;
const BufferIsBuffer = BufferCtor?.isBuffer;
BufferCtor?.isEncoding;
BufferCtor && uncurryThis(BufferCtor.prototype.slice);
BufferCtor && uncurryThis(BufferCtor.prototype.toString);
/* c8 ignore stop */
// packages/pasta/src/paths/shared.mts
/**
* @file Shared internals for the `paths/` module — the leaf-level primitives
*   every other path leaf depends on. Kept as a single file so `normalize`,
*   `predicates`, `conversion`, and `resolve` can layer above it without
*   circular imports.
*
*   - char-code constants + shared regexps
*   - `pathLikeToString` — `string | Buffer | URL` → `string`
*   - `normalizePath` and its `msysDriveToNative` / `foldPathForCompare` helpers
*     — they live at the leaf because `conversion` and `resolve` call
*     `normalizePath` and `predicates` calls `foldPathForCompare`. Hosting them
*     one layer up made `paths/normalize` import its own importers, and the
*     built CJS barrel then snapshotted those re-exports as `undefined`.
*     Nothing here may import a sibling `paths/*` leaf. That is the invariant
*     `scripts/repo/check/reexports-have-no-import-cycles.mts` enforces.
*/
const DRIVE_LETTER_REGEXP = /^[A-Za-z]:$/;
const msysDriveRegExp = /^\/([a-zA-Z])($|\/)/;
function appendNormalizedPathSegment(state, segment, prefix) {
	if (segment.length === 0 || segment === ".") return;
	if (segment === "..") collapsePathParent(state, prefix);
	else {
		state.collapsed += (state.collapsed.length === 0 ? "" : "/") + segment;
		state.segmentCount += 1;
	}
}
function collapsePathParent(state, prefix) {
	if (state.segmentCount > 0) {
		const lastSeparatorIndex = state.collapsed.lastIndexOf("/");
		if (lastSeparatorIndex === -1) {
			state.collapsed = "";
			state.segmentCount = 0;
			if (state.leadingDotDots > 0 && !prefix) {
				state.collapsed = "..";
				state.leadingDotDots = 1;
			}
		} else {
			const lastSegmentStart = lastSeparatorIndex + 1;
			if (state.collapsed.slice(lastSegmentStart) === "..") {
				state.collapsed = `${state.collapsed}/..`;
				state.leadingDotDots += 1;
			} else {
				state.collapsed = state.collapsed.slice(0, lastSeparatorIndex);
				state.segmentCount -= 1;
			}
		}
	} else if (!prefix) {
		state.collapsed = state.collapsed + (state.collapsed.length === 0 ? "" : "/") + "..";
		state.leadingDotDots += 1;
	}
}
/**
* Normalize a path for equality comparison — forward slashes, no trailing
* separator, lowercased on Windows.
*
* @example
*   ;```typescript
*   foldPathForCompare('C:\\Program Files\\') // 'c:/program files'
*   ```
*/
function foldPathForCompare(pathLike) {
	let normalized = normalizePath(pathLike);
	if (normalized.length > 1 && normalized.endsWith("/")) normalized = normalized.slice(0, -1);
	return isWin32() ? normalized.toLowerCase() : normalized;
}
function hasUncPathPrefix(filepath) {
	const first = StringPrototypeCharCodeAt(filepath, 0);
	return filepath.length > 2 && isPathSeparatorCode(first) && StringPrototypeCharCodeAt(filepath, 1) === first && StringPrototypeCharCodeAt(filepath, 2) !== first;
}
function hasUncPathShare(filepath) {
	const serverEnd = indexOfPathSeparator(filepath, skipPathSeparators(filepath, 2));
	return serverEnd > 2 && skipPathSeparators(filepath, serverEnd) < filepath.length;
}
/**
* Find the next path separator at or after an index.
*
* Scans char codes for `/` (47) and `\` (92) — the same two characters
* `slashRegExp` matches — and allocates nothing. Reaching the same answer
* through `search` costs a substring, an options bag, and a regex match per
* lookup, which a segment walk pays once per segment.
*
* @example
*   ;```typescript
*   indexOfPathSeparator('a/b', 0) // 1
*   indexOfPathSeparator('a/b', 2) // -1
*   indexOfPathSeparator('a\\b', 0) // 1
*   ```
*
* @param {string} filepath - The path to scan.
* @param {number} fromIndex - The index to start scanning at.
*
* @returns {number} The index of the first separator at or after `fromIndex`,
*   or -1 when there is none.
*/
function indexOfPathSeparator(filepath, fromIndex) {
	const { length } = filepath;
	for (let i = fromIndex; i < length; i += 1) {
		const code = StringPrototypeCharCodeAt(filepath, i);
		if (code === 47 || code === 92) return i;
	}
	return -1;
}
function isPathSeparatorCode(code) {
	return code === 47 || code === 92;
}
function msysDriveToNative(normalized) {
	/* c8 ignore start - Windows-only branch. */
	if (isWin32()) return normalized.replace(msysDriveRegExp, (_, letter, sep) => `${letter.toUpperCase()}:${sep || "/"}`);
	/* c8 ignore stop */
	return normalized;
}
function normalizedPathPrefix(filepath) {
	const namespaceKind = StringPrototypeCharCodeAt(filepath, 2);
	if (filepath.length > 4 && StringPrototypeCharCodeAt(filepath, 3) === 92 && (namespaceKind === 63 || namespaceKind === 46) && StringPrototypeCharCodeAt(filepath, 0) === 92 && StringPrototypeCharCodeAt(filepath, 1) === 92) return {
		__proto__: null,
		prefix: "//",
		start: 2
	};
	if (hasUncPathPrefix(filepath) && hasUncPathShare(filepath)) return {
		__proto__: null,
		prefix: "//",
		start: 2
	};
	const start = skipPathSeparators(filepath, 0);
	return {
		__proto__: null,
		prefix: start ? "/" : "",
		start
	};
}
/**
* Normalize a path by converting backslashes to forward slashes and collapsing
* segments.
*
* - Converts all backslashes (`\`) to forward slashes (`/`)
* - Collapses repeated slashes
* - Resolves `.` and `..` segments
* - Preserves UNC path prefixes (`//server/share`)
* - Preserves Windows namespace prefixes (`//./`, `//?/`)
* - Returns `.` for empty or collapsed paths
* - On Windows: MSYS drive letters `/c/path` become `C:/path`
*
* @example
*   ;```typescript
*   normalizePath('foo/bar//baz') // 'foo/bar/baz'
*   normalizePath('foo/./bar') // 'foo/bar'
*   normalizePath('foo/bar/../baz') // 'foo/baz'
*   normalizePath('C:\\Users\\u\\file.txt') // 'C:/Users/u/file.txt'
*   normalizePath('\\\\server\\share\\file') // '//server/share/file'
*   normalizePath('') // '.'
*   ```
*
* @param {string | Buffer | URL} pathLike - The path to normalize.
*
* @returns {string} The normalized path
*
* @security
* **WARNING**: This function resolves `..` patterns as part of normalization, which means
* paths like `/../etc/passwd` become `/etc/passwd`. When processing untrusted user input
* (HTTP requests, file uploads, URL parameters), you MUST validate for path traversal
* attacks BEFORE calling this function.
*/
function normalizePath(pathLike) {
	const filepath = pathLikeToString(pathLike);
	const { length } = filepath;
	if (length === 0) return ".";
	if (length === 1) return StringPrototypeCharCodeAt(filepath, 0) === 92 ? "/" : filepath;
	const initial = normalizedPathPrefix(filepath);
	const { prefix } = initial;
	let { start } = initial;
	let nextIndex = indexOfPathSeparator(filepath, start);
	if (nextIndex === -1) return normalizeSinglePathSegment(filepath.slice(start), prefix);
	const state = {
		collapsed: "",
		segmentCount: 0,
		leadingDotDots: 0
	};
	while (nextIndex !== -1) {
		appendNormalizedPathSegment(state, filepath.slice(start, nextIndex), prefix);
		start = skipPathSeparators(filepath, nextIndex + 1);
		nextIndex = indexOfPathSeparator(filepath, start);
	}
	appendNormalizedPathSegment(state, filepath.slice(start), prefix);
	const { collapsed } = state;
	if (collapsed.length === 0) return prefix || ".";
	if (DRIVE_LETTER_REGEXP.test(collapsed) && isPathSeparatorCode(StringPrototypeCharCodeAt(filepath, 2))) return msysDriveToNative(`${prefix}${collapsed}/`);
	return msysDriveToNative(prefix + collapsed);
}
function normalizeSinglePathSegment(segment, prefix) {
	if (segment === "." || segment.length === 0) return prefix || ".";
	if (segment === "..") return prefix ? StringPrototypeSlice(prefix, 0, -1) || "/" : "..";
	return msysDriveToNative(prefix + segment);
}
/**
* Convert a path-like value to a string.
*
* Converts various path-like types (string, Buffer, URL) into a normalized
* string representation. Handles different input formats and provides
* consistent string output for path operations.
*
* @example
*   ;```typescript
*   pathLikeToString('/home/user') // '/home/user'
*   pathLikeToString(Buffer.from('/tmp/file')) // '/tmp/file'
*   pathLikeToString(new URL('file:///home/user')) // '/home/user'
*   pathLikeToString(null) // ''
*   ```
*
* @param {string | Buffer | URL | null | undefined} pathLike - The value to
*   convert.
*
* @returns {string} The string representation, or empty string for
*   null/undefined.
*/
function pathLikeToString(pathLike) {
	if (pathLike === null || pathLike === void 0) return "";
	if (typeof pathLike === "string") return pathLike;
	if (BufferIsBuffer(pathLike)) return pathLike.toString("utf8");
	const url = getNodeUrl();
	if (pathLike instanceof URL) try {
		return url.fileURLToPath(pathLike);
	} catch {
		const pathname = pathLike.pathname;
		const decodedPathname = decodeURIComponent(pathname);
		/* c8 ignore start - Windows-only URL drive-letter handling. */
		if (isWin32() && StringPrototypeStartsWith(decodedPathname, "/")) {
			const letter = StringPrototypeCharCodeAt(decodedPathname, 1) | 32;
			if (!(decodedPathname.length >= 3 && letter >= 97 && letter <= 122 && StringPrototypeCharAt(decodedPathname, 2) === ":")) return decodedPathname;
		}
		/* c8 ignore stop */
		return decodedPathname;
	}
	return String(pathLike);
}
function skipPathSeparators(filepath, start) {
	while (isPathSeparatorCode(StringPrototypeCharCodeAt(filepath, start))) start += 1;
	return start;
}
uncurryThis(RegExp.prototype.exec);
uncurryThis(RegExp.prototype.test);
uncurryThis(RegExp.prototype[Symbol.match]);
uncurryThis(RegExp.prototype[Symbol.replace]);
// packages/pasta/src/paths/predicates.mts
/**
* Report whether a path sits at or under a root. Both sides must already be
* realpath'd.
*
* @example
*   ;```typescript
*   isPathWithinRoot('/repo/bin/git', '/repo') // true
*   isPathWithinRoot('/usr/bin/git', '/repo') // false
*   ```
*/
function isPathWithinRoot(candidate, root) {
	const left = foldPathForCompare(candidate);
	const right = foldPathForCompare(root);
	return left === right || left.startsWith(`${right}/`);
}
export { normalizePath as n, isPathWithinRoot as t };
