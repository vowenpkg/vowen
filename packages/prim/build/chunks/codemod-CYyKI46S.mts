import { t as __exportAll } from "./rolldown-runtime-Bij7YejJ.mts";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { n as validateRewrites } from "./validate-a0GB0hQG.mts";
import { t as parse } from "./acorn-wasm-BXIY-G_E.mts";
import { t as assertStaticDisambiguation } from "./runtime-xqIFVaCY.mts";
import { t as isAmbiguousMethod } from "./ambiguous-methods-B7tDSsg3.mts";
import { n as normalizePath } from "./predicates-BDzNtXXP.mts";
import { a as TYPE_NARROWING_STATIC_CALLS, c as guessReceiverType, i as TRACKED_GLOBALS, l as prototypePrimordialName, n as INTENTIONAL_NON_PRIMORDIAL_STATICS, o as UNAMBIGUOUS_PROTOTYPE_METHODS, r as NODE_MODULE_STATIC_METHODS, s as ctorPrimordialName, u as staticPrimordialName } from "./globals-DTcM2MMg.mts";
import { a as repairEndPositions, i as findOpenParen, n as buildByteToCharMap, o as skipTrivia, r as findClosingParen, s as walkAst, t as atomicWrite } from "./source-text-C-nILU5R.mts";
// packages/prim/src/collect-rewrites.mts
/**
* Walk `ast` and append every applicable primordial rewrite to `rewrites`,
* recording introduced primordials in `usedPrimordials`. Ambiguous methods
* without a static receiver classification stay unchanged.
*
* Returns the number of sites skipped (guessed receiver without
* `--include-guessed`, or unresolved ambiguous receiver) so the caller can
* fold the count into its total.
*/
function collectRewrites(options) {
	assertStaticDisambiguation(options.aiDisambiguate);
	const { ast, exported, includeGuessed, isTsFile, localName, nullable, rewrites, src, toChar, usedPrimordials } = {
		__proto__: null,
		...options
	};
	let skipped = 0;
	const bound = /* @__PURE__ */ new Set();
	function bind(pattern) {
		if (!pattern || typeof pattern !== "object") return;
		const binding = pattern;
		if (binding.type === "Identifier" && typeof binding.name === "string") {
			bound.add(binding.name);
			return;
		}
		if (binding.type === "Property") {
			bind(binding.value);
			return;
		}
		if (binding.type === "AssignmentPattern") {
			bind(binding.left);
			return;
		}
		if (binding.type === "RestElement") {
			bind(binding.argument);
			return;
		}
		for (const value of Object.values(binding)) if (Array.isArray(value)) value.forEach(bind);
	}
	walkAst(ast, (node) => {
		const binding = node;
		if (node.type === "VariableDeclarator") bind(node.id);
		if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
			bind(node.id);
			(binding.params || []).forEach(bind);
		}
		if (node.type === "ClassDeclaration" || node.type === "ClassExpression") bind(node.id);
		if (node.type === "CatchClause") bind(binding.param);
		if (node.type === "ImportSpecifier" || node.type === "ImportDefaultSpecifier" || node.type === "ImportNamespaceSpecifier") bind(binding.local);
	});
	function collectConstructorRewrite(node) {
		const callee = node.callee;
		if (callee?.type !== "Identifier" || bound.has(callee.name) || !TRACKED_GLOBALS.has(callee.name)) return;
		const ctor = ctorPrimordialName(callee.name);
		if (!exported.has(ctor)) return;
		const ctorNeedsBang = isTsFile && nullable && nullable.has(ctor);
		rewrites.push({
			start: toChar(callee.start),
			end: toChar(callee.end),
			replacement: localName(ctor) + (ctorNeedsBang ? "!" : "")
		});
		usedPrimordials.add(ctor);
	}
	function collectStaticRewrite(node, object, property) {
		if (INTENTIONAL_NON_PRIMORDIAL_STATICS.has(`${object.name}.${property.name}`)) return;
		if (TYPE_NARROWING_STATIC_CALLS.has(`${object.name}.${property.name}`)) return;
		const expected = staticPrimordialName(object.name, property.name);
		if (!exported.has(expected)) return;
		const needsBang = isTsFile && nullable && nullable.has(expected);
		rewrites.push({
			start: toChar(node.callee.start),
			end: toChar(node.callee.end),
			replacement: localName(expected) + (needsBang ? "!" : "")
		});
		usedPrimordials.add(expected);
	}
	function resolvePrototypeReceiver(object, property) {
		let receiverType = UNAMBIGUOUS_PROTOTYPE_METHODS.get(property.name);
		if (!receiverType) {
			if (NODE_MODULE_STATIC_METHODS.has(property.name)) return;
			if (isAmbiguousMethod(property.name)) {
				const guess = guessReceiverType(object.name);
				if (guess) {
					if (!includeGuessed) {
						skipped += 1;
						return;
					}
					receiverType = guess;
				} else {
					skipped += 1;
					return;
				}
			} else {
				const guess = guessReceiverType(object.name);
				if (!guess) return;
				if (!includeGuessed) {
					skipped += 1;
					return;
				}
				receiverType = guess;
			}
		}
		return receiverType;
	}
	function emitPrototypeRewrite(node, object, property, receiverType) {
		const expected = prototypePrimordialName(receiverType, property.name);
		if (!expected || !exported.has(expected)) return;
		const objSrc = src.slice(toChar(object.start), toChar(object.end));
		const argsSrc = node.arguments.length > 0 ? src.slice(toChar(node.arguments[0].start), toChar(node.arguments.at(-1).end)) : "";
		const callStart = toChar(node.callee.start);
		const lastArgEnd = node.arguments.length > 0 ? toChar(node.arguments.at(-1).end) : findOpenParen(src, toChar(node.callee.end));
		const callEnd = findClosingParen(src, lastArgEnd);
		if (callEnd < 0) return;
		const needsBang = isTsFile && nullable && nullable.has(expected);
		const fnName = localName(expected) + (needsBang ? "!" : "");
		const replacement = argsSrc ? `${fnName}(${objSrc}, ${argsSrc})` : `${fnName}(${objSrc})`;
		rewrites.push({
			start: callStart,
			end: callEnd,
			replacement
		});
		usedPrimordials.add(expected);
	}
	function eligibleMemberCall(node) {
		return node.type === "CallExpression" && !node.optional && !node.callee?.optional && !node.callee?.computed && node.callee?.type === "MemberExpression";
	}
	walkAst(ast, (node) => {
		if (node.type === "NewExpression") {
			collectConstructorRewrite(node);
			return;
		}
		if (!eligibleMemberCall(node) || !node.callee) return;
		const { object, property } = node.callee;
		if (!object || !property || property.type !== "Identifier" || object.type !== "Identifier") return;
		if (bound.has(object.name) && TRACKED_GLOBALS.has(object.name)) {
			skipped++;
			return;
		}
		if (TRACKED_GLOBALS.has(object.name)) {
			collectStaticRewrite(node, object, property);
			return;
		}
		if (!includeGuessed) {
			skipped++;
			return;
		}
		const receiverType = resolvePrototypeReceiver(object, property);
		if (receiverType === void 0) return;
		emitPrototypeRewrite(node, object, property, receiverType);
	});
	return { skipped };
}
// packages/prim/src/import-emit.mts
/**
* @file Primordials import/require emission for the codemod. Pure functions
*   over source strings: locate the insertion point below leading
*   shebang/JSDoc, merge-or-insert the `import { … } from '<specifier>'` (ESM)
*   or `const { … } = require('<specifier>')` (CJS) block, and apply a batch of
*   collected rewrite spans before emitting that block. Split out from
*   `source-text.mts` so the AST/byte mechanics and the import-block authoring
*   stay in separate domains.
*/
/**
* Apply collected rewrites to `source`, then emit the primordials import block.
*
* Dedupes rewrite spans by `[start, end]` (acorn-wasm's compact_serialize can
* surface the same node multiple times in the JSON tree), sorts them
* back-to-front so applied positions stay valid, splices each replacement into
* the source, and finally inserts the import / require block for every
* primordial introduced, merging into an existing block when there is one.
*
* When `importStyle.splitByLeaf` is set, one import is emitted per leaf with
* the leaf-resolved specifier; otherwise a single barrel import is emitted with
* the resolved specifier, which is either a string or a per-file function.
*
* Returns the rewritten source plus whether an import was added.
*/
function applyPrimordialsImports(source, rewrites, usedPrimordials, importStyle, absPath) {
	const aliasPrefix = importStyle?.aliasPrefix ?? "";
	const seen = /* @__PURE__ */ new Set();
	const deduped = [];
	for (let i = 0, { length } = rewrites; i < length; i += 1) {
		const r = rewrites[i];
		const key = `${r.start}:${r.end}`;
		if (seen.has(key)) continue;
		seen.add(key);
		deduped.push(r);
	}
	deduped.sort((a, b) => b.start - a.start);
	let out = source;
	for (let i = 0, { length } = deduped; i < length; i += 1) {
		const r = deduped[i];
		out = out.slice(0, r.start) + r.replacement + out.slice(r.end);
	}
	let newSource = out;
	let importAdded = false;
	if (importStyle.splitByLeaf) {
		const { exportToLeaf, leafSpecifier } = importStyle.splitByLeaf;
		const byLeaf = /* @__PURE__ */ new Map();
		const idents = [...usedPrimordials].toSorted();
		for (let i = 0, { length } = idents; i < length; i += 1) {
			const id = idents[i];
			const leaf = exportToLeaf.get(id);
			if (!leaf) continue;
			let arr = byLeaf.get(leaf);
			if (!arr) {
				arr = [];
				byLeaf.set(leaf, arr);
			}
			arr.push(id);
		}
		const leaves = [...byLeaf.keys()].toSorted();
		for (let i = 0, { length } = leaves; i < length; i += 1) {
			const leaf = leaves[i];
			const leafIdents = byLeaf.get(leaf).toSorted();
			const leafSpec = leafSpecifier(absPath, leaf);
			const out2 = ensureImports(newSource, leafIdents, {
				kind: importStyle.kind,
				specifier: leafSpec,
				aliasPrefix
			});
			newSource = out2.newSource;
			if (out2.importAdded) importAdded = true;
		}
	} else {
		const resolvedSpecifier = typeof importStyle.specifier === "function" ? importStyle.specifier(absPath) : importStyle.specifier;
		const result2 = ensureImports(newSource, [...usedPrimordials].toSorted(), {
			kind: importStyle.kind,
			specifier: resolvedSpecifier,
			aliasPrefix
		});
		newSource = result2.newSource;
		importAdded = result2.importAdded;
	}
	return {
		newSource,
		importAdded
	};
}
/**
* Insert the primordials import statement, or merge into an existing one.
*
* In ESM mode emits `import { X, Y } from '<specifier>'`. In CJS mode emits
* `const { X, Y } = require('<specifier>')`. If a matching import (same shape,
* same specifier) already exists in `source`, the new identifiers are merged
* into its destructure list while retaining existing entries; otherwise the new
* statement is inserted after the last existing import/require, or prepended if
* neither exists.
*
* Returns the rewritten source and a boolean indicating whether anything was
* added or changed, as opposed to the import already being present and
* complete.
*/
function ensureImports(source, identifiers, importStyle) {
	const { kind, specifier } = importStyle;
	const aliasPrefix = importStyle.aliasPrefix ?? "";
	const renderEntry = (name) => aliasPrefix ? kind === "esm" ? `${name} as ${aliasPrefix}${name}` : `${name}: ${aliasPrefix}${name}` : name;
	const { body, toChar } = moduleStatements(source);
	for (const statement of body) {
		const target = kind === "esm" ? namedImportTarget(source, statement, specifier, toChar) : requireImportTarget(statement, specifier, toChar);
		if (!target) continue;
		const { entries, insertAt, hasEntries } = target;
		const missing = identifiers.filter((name) => !entries.some((entry) => entry.imported === name && entry.local === aliasPrefix + name));
		if (missing.length === 0) return {
			newSource: source,
			importAdded: false
		};
		const additions = missing.toSorted().map(renderEntry).join(", ");
		const separator = hasEntries ? ", " : "";
		return {
			newSource: source.slice(0, insertAt) + additions + separator + source.slice(insertAt),
			importAdded: true
		};
	}
	const lastEnd = findInsertionPoint(source);
	const list = identifiers.map(renderEntry).join(", ");
	const newStmt = kind === "esm" ? `import { ${list} } from '${specifier}'\n` : `const { ${list} } = require('${specifier}')\n`;
	if (lastEnd === 0) return {
		newSource: newStmt + source,
		importAdded: true
	};
	return {
		newSource: source.slice(0, lastEnd) + "\n" + newStmt + source.slice(lastEnd),
		importAdded: true
	};
}
/**
* Find the character offset right after the last import / require statement at
* module scope. Returns the character offset right after the leading file-level
* JSDoc / shebang block when no import/require is found, so callers prepend
* BELOW the `@fileoverview` block instead of clobbering it.
*/
function findInsertionPoint(source) {
	const { body, toChar } = moduleStatements(source);
	let lastEnd = 0;
	for (const statement of body) if (statement.type === "ImportDeclaration" || statement.type === "VariableDeclaration" && statement.declarations?.some((declaration) => isRequireCall(declaration.init))) lastEnd = Math.max(lastEnd, toChar(statement.end));
	return lastEnd || leadingCommentEnd(source);
}
function namedImportTarget(source, statement, specifier, toChar) {
	if (statement.type !== "ImportDeclaration" || statement.source?.value !== specifier) return;
	const named = (statement.specifiers ?? []).filter((entry) => entry.type === "ImportSpecifier");
	if (named.length) return {
		entries: named.map((entry) => ({
			imported: entry.imported.name ?? String(entry.imported.value),
			local: entry.local.name
		})),
		insertAt: toChar(named[0].start),
		hasEntries: true
	};
	if ((statement.specifiers ?? []).length === 0) {
		const opening = skipTrivia(source, toChar(statement.start) + 6);
		if (source[opening] === "{") return {
			entries: [],
			insertAt: opening + 1,
			hasEntries: false
		};
	}
}
function isRequireCall(init) {
	return init?.type === "CallExpression" && init.callee?.type === "Identifier" && init.callee.name === "require";
}
function requireImportTarget(statement, specifier, toChar) {
	if (statement.type !== "VariableDeclaration") return;
	for (const declaration of statement.declarations ?? []) {
		const init = declaration.init;
		if (declaration.id.type !== "ObjectPattern" || !isRequireCall(init) || init.arguments?.length !== 1 || init.arguments[0]?.value !== specifier) continue;
		const properties = declaration.id.properties ?? [];
		if (properties.some((property) => property.type === "RestElement")) continue;
		return {
			entries: properties.filter((property) => property.type === "Property" && !property.computed).map((property) => ({
				imported: property.key.name ?? String(property.key.value),
				local: propertyLocalName(property)
			})),
			insertAt: properties.length ? toChar(properties[0].start) : toChar(declaration.id.start) + 1,
			hasEntries: properties.length > 0
		};
	}
}
function propertyLocalName(property) {
	const value = property.value;
	return value?.type === "Identifier" ? value.name : value?.left?.name ?? "";
}
/**
* Parse only actual module statements; type stripping preserves offsets.
*/
function moduleStatements(source) {
	const options = {
		ecmaVersion: "latest",
		sourceType: "module",
		ranges: true,
		allowHashBang: true,
		allowAwaitOutsideFunction: true
	};
	let ast;
	try {
		ast = parse(source, options);
	} catch {
		ast = parse(stripTypeScriptTypes(source, { mode: "strip" }), options);
	}
	const offsets = buildByteToCharMap(source);
	return {
		body: ast.body,
		toChar: (offset) => offsets?.[offset] ?? offset
	};
}
function leadingCommentEnd(source) {
	let pos = 0;
	if (source.startsWith("#!")) {
		const nl = source.indexOf("\n", pos);
		pos = nl === -1 ? source.length : nl + 1;
	}
	while (pos < source.length && /\s/.test(source[pos])) pos++;
	if (source.startsWith("/*", pos)) {
		const close = source.indexOf("*/", pos);
		if (close !== -1) {
			pos = close + 2;
			if (source.charCodeAt(pos) === 10) pos++;
		} else pos = 0;
	} else if (source.startsWith("//", pos)) while (source.startsWith("//", pos)) {
		const nl = source.indexOf("\n", pos);
		pos = nl === -1 ? source.length : nl + 1;
	}
	else pos = 0;
	return pos;
}
// packages/prim/src/codemod.mts
/**
* @file Codemod: rewrite call sites to use primordials. Strategy: collect all
*   rewrite spans (start/end positions in source) per file, then apply them
*   back-to-front so earlier positions don't shift after replacement. After
*   rewriting, prepend an import block for every primordial introduced. What
*   gets rewritten:
*
*   - Static method `Object.keys(x)` → `ObjectKeys(x)`
*   - Static method `Math.ceil(n)` → `MathCeil(n)`
*   - Static method `JSON.parse(s)` → `JSONParse(s)`
*   - Constructor `new TypeError(msg)` → `new TypeErrorCtor(msg)`
*   - Prototype method, with `--include-guessed` or unambiguous-method match:
*     `arr.map(fn)` → `ArrayPrototypeMap(arr, fn)` What is NOT rewritten:
*   - Patterns whose primordial isn't exported yet — they show up in `prim gaps`
*     and need a surface addition first.
*   - Property-only access (`Symbol.iterator`) — out of scope; it's a constant
*     reference, not a call. Default mode is dry-run. `--apply` actually writes
*     the files.
*/
var codemod_exports = /* @__PURE__ */ __exportAll({
	applyCodemod: () => applyCodemod,
	rewriteFile: () => rewriteFile,
	walkDir: () => walkDir
});
const DEFAULT_PRIMORDIALS_IMPORT_SPECIFIER = "./primordials.mjs";
const REWRITABLE_EXTENSIONS = /* @__PURE__ */ new Set([
	".cjs",
	".cts",
	".js",
	".jsx",
	".mjs",
	".mts",
	".ts",
	".tsx"
]);
const TS_EXTENSIONS = /* @__PURE__ */ new Set([
	".cts",
	".mts",
	".ts",
	".tsx"
]);
async function applyCodemod({ aiDisambiguate = false, apply, exported, importStyle = {
	kind: "esm",
	specifier: DEFAULT_PRIMORDIALS_IMPORT_SPECIFIER
}, includeGuessed, localPrimordialsPath, nullable = /* @__PURE__ */ new Set(), scanDir, targetRoot, validate = true }) {
	assertStaticDisambiguation(aiDisambiguate);
	const result = {
		filesChanged: 0,
		rewriteCount: 0,
		skipped: 0,
		files: [],
		plans: []
	};
	const primordialsRoot = localPrimordialsPath ? `${normalizePath(path.resolve(localPrimordialsPath))}/` : void 0;
	const useTwoPhase = apply && validate !== false;
	const plans = result.plans;
	const reportEntries = [];
	for (const abs of walkDir(scanDir)) {
		if (primordialsRoot && normalizePath(abs).startsWith(primordialsRoot)) continue;
		const rel = path.relative(targetRoot, abs);
		const fileResult = await rewriteFile({
			absPath: abs,
			aiDisambiguate,
			apply: useTwoPhase ? false : apply,
			exported,
			importStyle,
			includeGuessed,
			nullable,
			relPath: rel,
			targetRoot
		});
		if (fileResult.rewrites > 0) {
			result.filesChanged += 1;
			result.rewriteCount += fileResult.rewrites;
			reportEntries.push({
				file: rel,
				rewrites: fileResult.rewrites,
				importAdded: fileResult.importAdded
			});
			if (fileResult.newSource !== void 0) plans.push({
				absPath: abs,
				relPath: rel,
				newSource: fileResult.newSource
			});
		}
		result.skipped += fileResult.skipped;
	}
	function writeValidatedPlans() {
		for (let i = 0, { length } = plans; i < length; i += 1) {
			const plan = plans[i];
			atomicWrite(plan.absPath, plan.newSource);
		}
	}
	if (useTwoPhase) {
		const findings = validateRewrites(plans, { primordialsRoot });
		if (findings.length > 0) {
			result.validationFailed = true;
			result.validationFindings = findings;
			return result;
		}
		writeValidatedPlans();
	}
	result.files = reportEntries;
	return result;
}
/**
* Rewrite one file. Returns `{ rewrites, importAdded, skipped }`.
*
* Each rewrite is recorded as a `{ start, end, replacement, primordial }`
* tuple, then applied right-to-left so positions stay valid.
*
* The async result preserves the programmatic API. Classification is static;
* AI opt-ins are rejected before reading or changing source.
*/
async function rewriteFile({ absPath, aiDisambiguate, apply, exported, importStyle, includeGuessed, nullable, source }) {
	assertStaticDisambiguation(aiDisambiguate);
	const aliasPrefix = importStyle?.aliasPrefix ?? "";
	const localName = (name) => aliasPrefix + name;
	const src = source ?? readFileSync(absPath, "utf8");
	const ext = path.extname(absPath);
	const isTsFile = TS_EXTENSIONS.has(ext);
	let parseSrc = src;
	if (isTsFile) try {
		parseSrc = stripTypeScriptTypes(src, { mode: "strip" });
	} catch {
		return {
			rewrites: 0,
			importAdded: false,
			skipped: 0
		};
	}
	let ast;
	try {
		ast = parse(parseSrc, {
			ecmaVersion: "latest",
			sourceType: "module",
			locations: false,
			ranges: true,
			allowImportExportEverywhere: true,
			allowAwaitOutsideFunction: true,
			allowHashBang: true
		});
	} catch {
		return {
			rewrites: 0,
			importAdded: false,
			skipped: 0
		};
	}
	repairEndPositions(ast);
	const byteToChar = buildByteToCharMap(src);
	const toChar = (off) => byteToChar === void 0 ? off : byteToChar[off] ?? off;
	const rewrites = [];
	const usedPrimordials = /* @__PURE__ */ new Set();
	const { skipped } = collectRewrites({
		aiDisambiguate,
		ast,
		exported,
		includeGuessed,
		isTsFile,
		localName,
		nullable,
		rewrites,
		src,
		toChar,
		usedPrimordials
	});
	if (rewrites.length === 0) return {
		rewrites: 0,
		importAdded: false,
		skipped
	};
	const { importAdded, newSource } = applyPrimordialsImports(src, rewrites, usedPrimordials, importStyle, absPath);
	const changed = newSource !== src;
	if (apply && changed) atomicWrite(absPath, newSource);
	return {
		rewrites: rewrites.length,
		importAdded,
		skipped,
		newSource: changed ? newSource : void 0
	};
}
function* walkDir(dir, skipDirs = [
	"external",
	"node_modules",
	".cache"
], skipFiles = [
	"primordials.cjs",
	"primordials.cts",
	"primordials.js",
	"primordials.mjs",
	"primordials.mts",
	"primordials.ts"
]) {
	for (const entry of readdirSync(dir)) {
		if (skipDirs.includes(entry) || skipFiles.includes(entry)) continue;
		const abs = path.join(dir, entry);
		if (statSync(abs).isDirectory()) yield* walkDir(abs, skipDirs, skipFiles);
		else if (REWRITABLE_EXTENSIONS.has(path.extname(entry))) yield abs;
	}
}
export { codemod_exports as n, rewriteFile as r, applyCodemod as t };
