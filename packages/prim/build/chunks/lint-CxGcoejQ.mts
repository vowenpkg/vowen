import { t as __exportAll } from "./rolldown-runtime-Bij7YejJ.mts";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { n as walk } from "./acorn-wasm-BXIY-G_E.mts";
// packages/prim/src/lint.mts
/**
* @file `prim lint` — structural lint rules for primordials usage. Currently
*   encoded rules:
*
*   - **ctor-rename**: constructor-shaped primordials (`Array`, `Set`, `Map`,
*     `TypeError`, etc.) imported from `primordials` MUST be aliased `<Name>:
*     <Name>Ctor` to avoid shadowing the global: const { Array: ArrayCtor, Set:
*     SetCtor } = primordials // OK const { Array, Set } = primordials //
*     VIOLATION Same idea for any other alias (`Array: A`, `Set: MySet`) — the
*     local name must be exactly `<Name>Ctor`. The file walks source code,
*     parses every `const { ... } = primordials` destructure, and reports
*     violations with file:line:column locations. Future lint rules slot into
*     the same visitor.
*/
var lint_exports = /* @__PURE__ */ __exportAll({
	buildLineStarts: () => buildLineStarts,
	classifySource: () => classifySource,
	describeSource: () => describeSource,
	formatLintFindings: () => formatLintFindings,
	lineColumnAt: () => lineColumnAt,
	lintSource: () => lintSource
});
const CTOR_NAMES = /* @__PURE__ */ new Set([
	"AggregateError",
	"Array",
	"ArrayBuffer",
	"BigInt",
	"BigInt64Array",
	"BigUint64Array",
	"Boolean",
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
	"Map",
	"Number",
	"Object",
	"Promise",
	"Proxy",
	"RangeError",
	"ReferenceError",
	"RegExp",
	"Set",
	"String",
	"Symbol",
	"SyntaxError",
	"TypeError",
	"Uint8Array",
	"Uint8ClampedArray",
	"Uint16Array",
	"Uint32Array",
	"URIError",
	"WeakMap",
	"WeakRef",
	"WeakSet"
]);
const TS_EXTENSIONS = /* @__PURE__ */ new Set([
	".cts",
	".mts",
	".ts",
	".tsx"
]);
const JS_EXTENSIONS = /* @__PURE__ */ new Set([
	".cjs",
	".js",
	".jsx",
	".mjs"
]);
const PARSE_OPTIONS = {
	allowAwaitOutsideFunction: true,
	allowHashBang: true,
	allowImportExportEverywhere: true,
	ecmaVersion: "latest",
	locations: false,
	sourceType: "module"
};
function buildLineStarts(src) {
	const starts = [0];
	for (let i = 0; i < src.length; i += 1) if (src.charCodeAt(i) === 10) starts.push(i + 1);
	return starts;
}
/**
* Default set of source identifiers / require specifiers that we consider
* "primordials-shaped" — destructures from these sources are subject to
* ctor-rename and other primordials lint rules. The user can extend this via
* `--primordials-source <name>` (CLI flag, repeatable).
*
* Defaults cover the patterns we know about today:
*
* - `primordials` — Node bootstrap global (in `lib/internal/...`).
* - `internal/vowen/safe-references` — vowen-runtime's curated re-export of
*   cached primordial references.
* - `safe-references` — short form, usable when require resolution allows.
*/
const DEFAULT_PRIMORDIAL_SOURCES = [
	"primordials",
	"internal/vowen/safe-references",
	"safe-references"
];
/**
* Identifies the "kind" of a destructuring init expression. Returns the
* canonical source name (e.g. `primordials`, `internal/foo`) for sources we
* recognize, or `null` for everything else.
*/
function classifySource(node, primordialSources) {
	if (!node) return;
	if (node.type === "Identifier") return primordialSources.has(node.name) ? node.name : void 0;
	if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "require" && node.arguments?.[0]?.type === "Literal" && typeof node.arguments[0].value === "string") {
		const spec = node.arguments[0].value;
		if (primordialSources.has(spec)) return spec;
		const segments = spec.split("/");
		const tail = segments[segments.length - 1];
		if (tail && primordialSources.has(tail)) return spec;
		return;
	}
}
/**
* Pretty-print the source for finding output.
*/
function describeSource(node) {
	if (!node) return "<unknown>";
	if (node.type === "Identifier") return node.name;
	if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "require" && node.arguments?.[0]?.type === "Literal") return `require('${node.arguments[0].value}')`;
	return node.type;
}
function formatLintFindings(findings, ctx) {
	if (findings.length === 0) return `${ctx.targetName}: no lint violations.\n`;
	const lines = [`${ctx.targetName} (lint): ${findings.length} violation(s)\n`];
	for (let i = 0, { length } = findings; i < length; i += 1) {
		const f = findings[i];
		lines.push(`  [${f.rule}] ${f.file}:${f.line}:${f.column}  destructured \`${f.name}\` from ${f.source}; expected \`${f.name}: ${f.expected}\``);
	}
	return lines.join("\n") + "\n";
}
function lineColumnAt(lineStarts, offset) {
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo < hi) {
		const mid = lo + hi + 1 >>> 1;
		if (lineStarts[mid] <= offset) lo = mid;
		else hi = mid - 1;
	}
	return {
		line: lo + 1,
		column: offset - lineStarts[lo] + 1
	};
}
function lintSource({ targetRoot, scanDir, skipDirs, skipFiles, primordialSources }) {
	const findings = [];
	const seen = /* @__PURE__ */ new Set();
	const dirsToSkip = new Set(skipDirs ?? [
		"external",
		"node_modules",
		".cache"
	]);
	const filesToSkip = new Set(skipFiles ?? []);
	const sourceList = primordialSources ?? DEFAULT_PRIMORDIAL_SOURCES;
	const sources = new Set(sourceList);
	const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const identifierSources = sourceList.filter((s) => /^[$\w]+$/.test(s));
	const bareIdentifierRe = identifierSources.length ? new RegExp(`(?:^|[^\\w/'"\`])(?:${identifierSources.map(escapeRegExp).join("|")})(?=$|[^\\w/'"\`])`) : void 0;
	const currentFile = {
		relPath: "",
		src: "",
		lineStarts: void 0
	};
	function recordCtorRename(name, source, offset) {
		currentFile.lineStarts ??= buildLineStarts(currentFile.src);
		const { line, column } = lineColumnAt(currentFile.lineStarts, offset);
		const dedupKey = `ctor-rename:${currentFile.relPath}:${line}:${column}:${name}`;
		if (seen.has(dedupKey)) return;
		seen.add(dedupKey);
		findings.push({
			rule: "ctor-rename",
			file: currentFile.relPath,
			line,
			column,
			name,
			expected: `${name}Ctor`,
			source
		});
	}
	const visitors = { VariableDeclarator(node) {
		if (node.id?.type !== "ObjectPattern" || !node.init) return;
		if (!classifySource(node.init, sources)) return;
		const sourceDesc = describeSource(node.init);
		for (const prop of node.id.properties) {
			if (prop.type !== "Property" || prop.key?.type !== "Identifier" || !CTOR_NAMES.has(prop.key.name)) continue;
			if (prop.shorthand) {
				recordCtorRename(prop.key.name, sourceDesc, prop.key.start);
				continue;
			}
			if (prop.value?.type === "Identifier" && prop.value.name !== `${prop.key.name}Ctor`) recordCtorRename(prop.key.name, sourceDesc, prop.key.start);
		}
	} };
	function mayReferencePrimordialSource(rawSrc) {
		if (!rawSrc.includes("{") || !rawSrc.includes("}") || !rawSrc.includes("=")) return false;
		if (rawSrc.includes("\\u")) return true;
		let hasSourceToken = false;
		for (let i = 0, { length } = sourceList; i < length; i += 1) if (rawSrc.includes(sourceList[i])) {
			hasSourceToken = true;
			break;
		}
		if (!hasSourceToken) return false;
		if (rawSrc.includes("require")) return true;
		return bareIdentifierRe ? bareIdentifierRe.test(rawSrc) : false;
	}
	function lintFile(absPath, relPath) {
		const ext = path.extname(absPath);
		const rawSrc = readFileSync(absPath, "utf8");
		if (!mayReferencePrimordialSource(rawSrc)) return;
		let src = rawSrc;
		if (TS_EXTENSIONS.has(ext)) try {
			src = stripTypeScriptTypes(rawSrc, { mode: "strip" });
		} catch {
			return;
		}
		currentFile.relPath = relPath;
		currentFile.src = src;
		currentFile.lineStarts = void 0;
		try {
			walk(src, visitors, PARSE_OPTIONS);
		} catch {}
	}
	function* walkDir(dir) {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (dirsToSkip.has(entry.name) || filesToSkip.has(entry.name)) continue;
			const abs = path.join(dir, entry.name);
			if (entry.isSymbolicLink() ? statSync(abs).isDirectory() : entry.isDirectory()) yield* walkDir(abs);
			else {
				const ext = path.extname(entry.name);
				if (TS_EXTENSIONS.has(ext) || JS_EXTENSIONS.has(ext)) yield abs;
			}
		}
	}
	for (const abs of walkDir(scanDir)) lintFile(abs, path.relative(targetRoot, abs));
	return findings;
}
export { lintSource as n, lint_exports as r, formatLintFindings as t };
