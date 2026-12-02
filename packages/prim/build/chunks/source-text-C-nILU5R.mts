import { closeSync, fsyncSync, lstatSync, openSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
// packages/pasta/src/safe-delete.mts
function validateRelative(relative) {
	if (typeof relative !== "string" || !relative || path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative) || relative.includes("\\") || /[:*?[\]{}\0]/.test(relative) || relative.split("/").some((p) => !p || p === "." || p === ".." || p === ".git")) throw new Error("Delete requires a literal descendant path");
}
function targetWithinRoot(relative, root) {
	if (typeof root !== "string" || !root) throw new TypeError("An explicit root is required");
	validateRelative(relative);
	if (lstatSync(root).isSymbolicLink()) throw new Error("Delete root must not be a symlink");
	let current = realpathSync(root);
	if (current === path.parse(current).root) throw new Error("Refusing filesystem root as deletion boundary");
	const parts = relative.split("/");
	for (let i = 0; i < parts.length; i++) {
		current = path.join(current, parts[i]);
		try {
			const info = lstatSync(current);
			if (info.isSymbolicLink()) throw new Error("Refusing symlink in delete path");
			if (i < parts.length - 1 && !info.isDirectory()) throw new Error("Delete ancestor is not a directory");
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
	}
	return current;
}
function safeDeleteSync(relative, { root, recursive = false } = {}) {
	rmSync(targetWithinRoot(relative, root), {
		recursive,
		force: true
	});
}
// packages/prim/src/source-text.mts
/**
* @file Source-text mechanics for the primordials codemod. Pure functions over
*   raw source strings and parsed ASTs: atomic file writes, closing-paren
*   scanning, acorn-wasm end-position repair, byte→char offset mapping, and AST
*   walking. The codemod orchestration in `codemod.mts` consumes these; keeping
*   them here isolates the byte-level details from the rewrite-planning logic.
*   Import/require block emission lives in `import-emit.mts`.
*/
/**
* Atomic write: write to `<path>.tmp-<pid>-<rand>`, fsync, rename. Guarantees
* concurrent readers see either the old content or the new — never the partial
* write that triggers `Unexpected token` in vitest immediately after build.
*
* **Why:** Past incident — vowen-utilities CI macOS + ubuntu flake where
* `dist/external/normalize-package-data.js` reported `SyntaxError: Unexpected
* token '{'` at col 34 of line 4. Root cause: the transform-primordials codemod
* `writeFileSync`'d every bundled file in `dist/external/` unconditionally;
* test workers reading the same file mid-write saw a half-flushed buffer. Now
* we (1) skip the write when content is unchanged (handled by the `newSource
* !== src` guard at the call site) and (2) rename-in atomically when we do
* write.
*/
function atomicWrite(absPath, content) {
	const tmpPath = `${absPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
	let fd;
	try {
		fd = openSync(tmpPath, "w", 420);
		writeSync(fd, content);
		fsyncSync(fd);
	} catch (e) {
		if (fd !== void 0) try {
			closeSync(fd);
		} catch {}
		try {
			safeDeleteSync(path.basename(tmpPath), { root: path.dirname(tmpPath) });
		} catch {}
		throw e;
	}
	closeSync(fd);
	renameSync(tmpPath, absPath);
}
/**
* Build a sparse byte-offset → char-offset map for `src`. Returns `null` when
* the source is pure ASCII (every byte == every char) so the caller can
* fast-path identity translation.
*
* The returned array has one entry per UTF-8 byte position: arr[B] gives the
* char index that byte starts. Bytes inside a multi-byte codepoint share the
* char index of the codepoint's lead byte.
*/
function buildByteToCharMap(src) {
	let hasNonAscii = false;
	for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) >= 128) {
		hasNonAscii = true;
		break;
	}
	if (!hasNonAscii) return;
	const buf = Buffer.from(src, "utf8");
	const map = Array.from({ length: buf.length + 1 });
	let charIdx = 0;
	let byteIdx = 0;
	for (let i = 0; i < src.length; i++) {
		const code = src.codePointAt(i);
		let byteLen;
		if (code < 128) byteLen = 1;
		else if (code < 2048) byteLen = 2;
		else if (code < 65536) byteLen = 3;
		else {
			byteLen = 4;
			i++;
		}
		for (let j = 0; j < byteLen; j++) map[byteIdx + j] = charIdx;
		byteIdx += byteLen;
		charIdx += byteLen === 4 ? 2 : 1;
	}
	map[byteIdx] = charIdx;
	return map;
}
/**
* Scan `src` forward from `from` (exclusive) until we hit the matching `)` for
* an open call. Returns the char index AFTER the `)`, or -1 if no `)` is found
* before EOF. Tolerates whitespace, line comments, block comments, and trailing
* commas. Doesn't try to handle arbitrarily-nested expressions — callers pass
* `from` set to the known end of the last argument, so we're scanning within
* the remaining `<ws>* (,)? <ws>* )` slice.
*/
function findClosingParen(src, from) {
	let i = from;
	while (i < src.length) {
		i = skipTrivia(src, i);
		if (i >= src.length) break;
		const c = src.charCodeAt(i);
		if (c === 44) {
			i++;
			continue;
		}
		if (c === 41) return i + 1;
		return -1;
	}
	return -1;
}
/**
* Scan `src` forward from `from` for a call's own `(`, returning the char index
* just after it, or -1 when the next meaningful character is something else.
*
* A call with no arguments has no last argument to scan from, so
* {@link findClosingParen} would start on the opening paren and bail. Starting
* it one past that paren is what lets `s.charAt()` be rewritten at all.
*/
function findOpenParen(src, from) {
	const i = skipTrivia(src, from);
	return src.charCodeAt(i) === 40 ? i + 1 : -1;
}
function repairArrayEndPositions(children) {
	let m = 0;
	for (const child of children) {
		const e = repairEndPositions(child);
		if (e > m) m = e;
	}
	return m;
}
/**
* Repair AST end positions in place. Walks depth-first; for each node whose
* `end` is missing or smaller than the computed end of its children, replaces
* it with the maximum end seen across descendants.
*
* Workaround for acorn-wasm's compact_serialize emitting `0` (or other stale
* data-field bits) as `end` for node kinds whose data field doesn't pack the
* end position in its high 32 bits. Inner expression nodes (Identifier,
* Literal, MemberExpression after the fix in this file's earlier session, etc.)
* have correct ends; this function propagates those upward.
*
* Returns the possibly repaired end of `node` so parents can fold it into
* their own computation.
*/
function repairEndPositions(node) {
	if (!node || typeof node !== "object") return 0;
	if (Array.isArray(node)) return repairArrayEndPositions(node);
	const record = node;
	if (typeof record.type !== "string") return repairObjectEndPositions(record);
	let maxChildEnd = 0;
	const nodeKeys = Object.keys(record);
	for (let i = 0, { length } = nodeKeys; i < length; i += 1) {
		const key = nodeKeys[i];
		if (key === "loc" || key === "range" || key === "start" || key === "end" || key.startsWith("_")) continue;
		const e = repairEndPositions(record[key]);
		if (e > maxChildEnd) maxChildEnd = e;
	}
	const reportedEnd = typeof record.end === "number" ? record.end : 0;
	const start = typeof record.start === "number" ? record.start : 0;
	const correctedEnd = Math.max(start, maxChildEnd);
	if (reportedEnd < correctedEnd) {
		record.end = correctedEnd;
		return correctedEnd;
	}
	return reportedEnd;
}
function repairObjectEndPositions(record) {
	let m = 0;
	const objectKeys = Object.keys(record);
	for (let i = 0, { length } = objectKeys; i < length; i += 1) {
		const key = objectKeys[i];
		if (key === "loc" || key === "range" || key.startsWith("_")) continue;
		const e = repairEndPositions(record[key]);
		if (e > m) m = e;
	}
	return m;
}
/**
* The first index at or after `from` that is not whitespace, a line comment, or
* a block comment.
*/
function skipTrivia(src, from) {
	let i = from;
	while (i < src.length) {
		const c = src.charCodeAt(i);
		if (c === 32 || c === 9 || c === 10 || c === 13) {
			i++;
			continue;
		}
		if (c === 47 && src.charCodeAt(i + 1) === 47) {
			while (i < src.length && src.charCodeAt(i) !== 10) i++;
			continue;
		}
		if (c === 47 && src.charCodeAt(i + 1) === 42) {
			i += 2;
			while (i < src.length - 1) {
				if (src.charCodeAt(i) === 42 && src.charCodeAt(i + 1) === 47) {
					i += 2;
					break;
				}
				i++;
			}
			continue;
		}
		break;
	}
	return i;
}
/**
* Walk an AST manually since acorn-wasm's `simple` walker can't pass structured
* visitors that we want to share with codemod. This walker visits every node
* depth-first.
*/
function walkAst(node, visit) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		const children = node;
		for (const child of children) walkAst(child, visit);
		return;
	}
	const record = node;
	if (typeof record.type === "string") visit(record);
	const keys = Object.keys(record);
	for (let i = 0, { length } = keys; i < length; i += 1) {
		const key = keys[i];
		if (key === "loc" || key === "range" || key.startsWith("_")) continue;
		walkAst(record[key], visit);
	}
}
export { repairEndPositions as a, findOpenParen as i, buildByteToCharMap as n, skipTrivia as o, findClosingParen as r, walkAst as s, atomicWrite as t };
