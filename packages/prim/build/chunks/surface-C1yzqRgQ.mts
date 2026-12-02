import { t as __exportAll } from "./rolldown-runtime-Bij7YejJ.mts";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { t as parse } from "./acorn-wasm-BXIY-G_E.mts";
import { n as buildByteToCharMap } from "./source-text-C-nILU5R.mts";
import { t as isPathWithinRoot } from "./predicates-BDzNtXXP.mts";
import { t as GLOBAL_RECORD } from "./globals-DTcM2MMg.mts";
// packages/prim/src/surface.mts
var surface_exports = /* @__PURE__ */ __exportAll({
	loadPrimordialsSurface: () => loadPrimordialsSurface,
	parseExports: () => parseExports
});
/**
* @param {string} sourcePath - Path to a primordials source file (.ts or .js).
*
* @returns {Set<string>}
*/
const NODE_PRIMORDIAL_GLOBALS = [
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
	"Int16Array",
	"Int32Array",
	"Int8Array",
	"Map",
	"Number",
	"Object",
	"Promise",
	"RangeError",
	"ReferenceError",
	"RegExp",
	"Set",
	"String",
	"Symbol",
	"SyntaxError",
	"TypeError",
	"URIError",
	"Uint16Array",
	"Uint32Array",
	"Uint8Array",
	"Uint8ClampedArray",
	"WeakMap",
	"WeakRef",
	"WeakSet"
];
const NODE_PRIMORDIAL_NAMESPACES = [
	"Atomics",
	"JSON",
	"Math",
	"Proxy",
	"Reflect"
];
function capitalize(s) {
	if (!s) return s;
	return s[0].toUpperCase() + s.slice(1);
}
function collectNamespacePrimordials(exports) {
	for (let i = 0, { length } = NODE_PRIMORDIAL_NAMESPACES; i < length; i += 1) {
		const ns = NODE_PRIMORDIAL_NAMESPACES[i];
		const original = GLOBAL_RECORD[ns];
		if (!original) continue;
		for (const propName of Object.getOwnPropertyNames(original)) {
			if (propName === "constructor" || propName === "prototype") continue;
			const descriptor = Object.getOwnPropertyDescriptor(original, propName);
			if (descriptor && "value" in descriptor) exports.add(`${ns}${capitalize(propName)}`);
		}
	}
}
/**
* Compute the full set of primordials Node's bootstrap installs by enumerating
* the static + prototype methods of the upstream globals. This mirrors what
* `lib/internal/per_context/primordials.js` does at runtime via
* `copyPropsRenamed` + `copyPrototype` helpers — names like `ArrayPrototypeMap`
* aren't directly assigned in the source but installed by reflection, so
* name-only regex parsing misses them.
*/
function deriveNodeBootstrapSurface() {
	const exports = /* @__PURE__ */ new Set();
	collectNamespacePrimordials(exports);
	for (let i = 0, { length } = NODE_PRIMORDIAL_GLOBALS; i < length; i += 1) {
		const name = NODE_PRIMORDIAL_GLOBALS[i];
		const original = GLOBAL_RECORD[name];
		if (!original) continue;
		exports.add(name);
		for (const propName of Object.getOwnPropertyNames(original)) {
			if (propName === "length" || propName === "name" || propName === "prototype") continue;
			exports.add(`${name}${capitalize(propName)}`);
		}
		if (original.prototype) for (const propName of Object.getOwnPropertyNames(original.prototype)) {
			if (propName === "constructor") continue;
			exports.add(`${name}Prototype${capitalize(propName)}`);
		}
	}
	for (const safe of [
		"SafeMap",
		"SafeWeakMap",
		"SafeSet",
		"SafeWeakSet",
		"SafeFinalizationRegistry",
		"SafeWeakRef",
		"SafeArrayIterator",
		"SafeStringIterator",
		"SafePromisePrototypeFinally",
		"SafePromiseAll",
		"SafePromiseAllReturnVoid",
		"SafePromiseAllReturnArrayLike",
		"SafePromiseAllSettled",
		"SafePromiseAllSettledReturnVoid",
		"SafePromiseAny",
		"SafePromiseRace",
		"SafePromisePrototypeCatch"
	]) exports.add(safe);
	for (const helper of [
		"uncurryThis",
		"applyBind",
		"makeSafe",
		"IteratorPrototype",
		"AsyncIteratorPrototype",
		"globalThis"
	]) exports.add(helper);
	return exports;
}
/**
* Find a usable primordials source.
*
* Explicit sources remain inside the target. Otherwise use its installed
* package.
*
* @param {string} targetRoot - The repo being audited.
* @param {string} [surfacePath] - Explicit path to a primordials source file.
*
* @returns {{ source: string; exports: Set<string> }}
*/
function loadPrimordialsSurface(targetRoot, surfacePath) {
	if (surfacePath) {
		const resolved = path.resolve(targetRoot, surfacePath);
		if (!existsSync(resolved) || !isPathWithinRoot(realpathSync(resolved), realpathSync(targetRoot))) throw new Error(`Primordials surface is unavailable or external. Where: ${resolved}. Saw a missing or external source; wanted a source inside ${targetRoot}. Fix: provide a contained --surface path.`);
		return {
			__proto__: null,
			source: resolved,
			...parseExports(resolved)
		};
	}
	for (const relative of [".vowen/scripts/lib/primordials"]) {
		const local = path.join(targetRoot, relative);
		if (existsSync(local)) return {
			__proto__: null,
			source: local,
			...parseExports(local)
		};
	}
	throw new Error("No local primordial surface. Inline the primordial helpers or pass a contained --surface directory.");
}
function surfaceFiles(sourcePath) {
	if (statSync(sourcePath).isFile()) return [sourcePath];
	return readdirSync(sourcePath).toSorted().filter((name) => [
		".js",
		".mjs",
		".cjs",
		".ts",
		".mts",
		".cts"
	].includes(path.extname(name)) && !name.endsWith(".d.ts")).map((name) => {
		const file = path.join(sourcePath, name);
		if (!isPathWithinRoot(realpathSync(file), realpathSync(sourcePath))) throw new Error("Primordial leaf escapes its source directory");
		return file;
	}).filter((file) => statSync(file).isFile());
}
function exportedBindings(pattern, result) {
	if (!pattern) return;
	if (pattern.type === "Identifier") {
		if (pattern.name) result.add(pattern.name);
		return;
	}
	if (pattern.type === "Property") {
		if (typeof pattern.value !== "string") exportedBindings(pattern.value, result);
		return;
	}
	if (pattern.type === "RestElement") {
		exportedBindings(pattern.argument, result);
		return;
	}
	if (pattern.type === "AssignmentPattern") {
		exportedBindings(pattern.left, result);
		return;
	}
	for (const child of pattern.properties || pattern.elements || []) exportedBindings(child, result);
}
function collectAssignmentName(statement, names) {
	const assignment = statement.type === "ExpressionStatement" ? statement.expression : void 0;
	if (assignment?.type === "AssignmentExpression" && assignment.left?.type === "MemberExpression" && assignment.left.object?.name === "primordials" && !assignment.left.computed && assignment.left.property?.name) names.add(assignment.left.property.name);
}
function collectVariableExports(declarations, text, toChar, nullable, names) {
	for (const item of declarations) {
		exportedBindings(item.id, names);
		if (item.id?.type !== "Identifier" || !item.id.name || !item.init) continue;
		const type = text.slice(toChar(item.id.end || 0), toChar(item.init.start || 0)).replace(/['"][^'"]*['"]/g, "");
		if (/^\s*:[\s\S]*\bundefined\b/.test(type)) nullable.add(item.id.name);
	}
}
function collectExportSpecifiers(statement, names) {
	for (const item of statement.specifiers || []) {
		const exportedName = item.exported?.name || (typeof item.exported?.value === "string" ? item.exported.value : void 0);
		if (exportedName) names.add(exportedName);
	}
}
function collectExportNames(statement, text, toChar, nullable, names) {
	if (statement.type !== "ExportNamedDeclaration") return;
	const declaration = statement.declaration;
	if (declaration?.type === "VariableDeclaration") collectVariableExports(declaration.declarations || [], text, toChar, nullable, names);
	else if (declaration?.id?.name) names.add(declaration.id.name);
	collectExportSpecifiers(statement, names);
}
function parseLeaf(file, nullable) {
	const text = readFileSync(file, "utf8");
	const source = [
		".ts",
		".mts",
		".cts"
	].includes(path.extname(file)) ? stripTypeScriptTypes(text) : text;
	const program = parse(source, {
		ecmaVersion: "latest",
		sourceType: "module"
	});
	const names = /* @__PURE__ */ new Set();
	const offsets = buildByteToCharMap(source);
	const toChar = (offset) => offsets?.[offset] ?? offset;
	for (const statement of program.body) {
		collectAssignmentName(statement, names);
		collectExportNames(statement, text, toChar, nullable, names);
	}
	return names;
}
function parseExports(sourcePath) {
	const exports = /* @__PURE__ */ new Set(), nullable = /* @__PURE__ */ new Set(), exportToLeaf = /* @__PURE__ */ new Map();
	for (const file of surfaceFiles(sourcePath)) for (const name of parseLeaf(file, nullable)) {
		exports.add(name);
		exportToLeaf.set(name, path.basename(file));
	}
	if (sourcePath.includes("per_context/primordials") || sourcePath.endsWith("/bootstrap-surface.mjs")) for (const name of deriveNodeBootstrapSurface()) exports.add(name);
	return {
		__proto__: null,
		exports,
		nullable,
		exportToLeaf
	};
}
export { surface_exports as i, parseExports as n, surfaceFiles as r, loadPrimordialsSurface as t };
