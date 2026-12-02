import { t as auditDirectory } from "../chunks/audit-Yq9Q2zqq.mts";
import { r as rewriteFile, t as applyCodemod } from "../chunks/codemod-CYyKI46S.mts";
import { n as lintSource } from "../chunks/lint-CxGcoejQ.mts";
import { n as parseExports, r as surfaceFiles, t as loadPrimordialsSurface } from "../chunks/surface-C1yzqRgQ.mts";
import { realpathSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { t as parse } from "../chunks/acorn-wasm-BXIY-G_E.mts";
import { s as walkAst } from "../chunks/source-text-C-nILU5R.mts";
import { a as TYPE_NARROWING_STATIC_CALLS, c as guessReceiverType, i as TRACKED_GLOBALS, l as prototypePrimordialName, n as INTENTIONAL_NON_PRIMORDIAL_STATICS, r as NODE_MODULE_STATIC_METHODS, s as ctorPrimordialName, u as staticPrimordialName } from "../chunks/globals-DTcM2MMg.mts";
// packages/prim/src/transform.mts
function relativeSpecifier(file, target) {
	const relative = path.relative(path.dirname(file), target).split(path.sep).join("/");
	return relative.startsWith("./") || relative.startsWith("../") ? relative : "./" + relative;
}
function preparedTransform(options) {
	if (typeof options?.include !== "function") throw new TypeError("Primordial transforms require an explicit include(id) function.");
	if (typeof options.surface !== "string" || options.surface.length === 0) throw new TypeError("Primordial transforms require a copied local surface path.");
	const surface = path.resolve(options.surface);
	const leaves = surfaceFiles(surface);
	const surfacePaths = new Set(leaves.flatMap((file) => [path.resolve(file), realpathSync(file)]));
	const { exports: exported, nullable, exportToLeaf } = parseExports(surface);
	const leafPaths = new Map(leaves.map((file) => [path.basename(file), file]));
	return async function transform(source, id) {
		if (id.includes("\0") || id.includes("?") || id.includes("#") || !options.include(id)) return null;
		const extension = path.extname(id);
		if (![
			".js",
			".mjs",
			".ts",
			".mts"
		].includes(extension)) return null;
		const file = path.resolve(id);
		let physicalFile = file;
		try {
			physicalFile = realpathSync(file);
		} catch {}
		if (surfacePaths.has(file) || surfacePaths.has(physicalFile)) return null;
		let collision = false;
		try {
			const parsedSource = [".ts", ".mts"].includes(extension) ? stripTypeScriptTypes(source, { mode: "strip" }) : source;
			walkAst(parse(parsedSource, {
				ecmaVersion: "latest",
				sourceType: "module",
				allowHashBang: true
			}), (node) => {
				if (node.type === "Identifier" && exported.has(node.name)) collision = true;
			});
		} catch {
			return null;
		}
		if (collision) return null;
		const result = await rewriteFile({
			absPath: file,
			source,
			aiDisambiguate: false,
			apply: false,
			exported,
			nullable,
			includeGuessed: false,
			relPath: id,
			targetRoot: path.dirname(file),
			importStyle: {
				kind: "esm",
				splitByLeaf: {
					exportToLeaf,
					leafSpecifier: (absFile, leaf) => relativeSpecifier(absFile, leafPaths.get(leaf))
				}
			}
		});
		if (result.newSource === void 0) return null;
		const output = [".ts", ".mts"].includes(extension) ? stripTypeScriptTypes(result.newSource, { mode: "strip" }) : result.newSource;
		parse(output, {
			ecmaVersion: "latest",
			sourceType: "module",
			allowHashBang: true
		});
		return {
			code: result.newSource,
			map: null,
			rewrites: result.rewrites,
			skipped: result.skipped
		};
	};
}
/**
* Rewrite in-memory ESM JavaScript/TypeScript without writes or AI. JSX and CJS
* are declined.
*/
async function transformPrimordials(source, id, options) {
	return preparedTransform(options)(source, id);
}
/**
* Rolldown-compatible adapter; cache the copied surface for this build.
*/
function primordialTransform(options) {
	const transform = preparedTransform(options);
	return {
		name: "vowen-primordials",
		async transform(source, id) {
			const result = await transform(source, id);
			return result ? {
				code: result.code,
				map: null
			} : null;
		}
	};
}
export { INTENTIONAL_NON_PRIMORDIAL_STATICS, NODE_MODULE_STATIC_METHODS, TRACKED_GLOBALS, TYPE_NARROWING_STATIC_CALLS, applyCodemod, auditDirectory, ctorPrimordialName, guessReceiverType, lintSource, loadPrimordialsSurface, primordialTransform, prototypePrimordialName, staticPrimordialName, transformPrimordials };
