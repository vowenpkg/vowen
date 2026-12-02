import { existsSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { n as normalizePath } from "./predicates-BDzNtXXP.mts";
import { t as parse } from "./acorn-wasm-BXIY-G_E.mts";
// packages/prim/src/validate.mts
/**
* @file Cross-batch validation for `prim mod`. After the codemod computes a
*   per-file plan (new content + new imports), THIS module walks the plan to
*   catch problems that no single-file rewrite can see:
*
*   - **Self-imports**: `primordials/number.ts` rewritten to `import {
*     NumberParseInt } from './number'`. Single-file-checks accept it; the
*     module fails to load at runtime.
*   - **Cross-leaf cycles within primordials**: `primordials/array.ts` → imports
*     `MapCtor` from `./map-set` which transitively imports back. Breaks `pnpm
*     install`'s `prepare` phase.
*   - **Unparseable output**: a botched rewrite shifted offsets and produced a
*     syntactically invalid file. Cheap node-builtin parser catches it before
*     ship. The validator runs BEFORE any disk writes happen. Failures abort
*     the whole apply pass — partial-rewrite working trees are the worst
*     failure mode the tool can produce (40 dirty files, half broken, manual
*     `git checkout` to recover). Uses `@vowen/utilities/shell/parse` patterns +
*     `node:fs` (lib's readFileUtf8 is async; the prim tool is sync). All paths
*     are normalized via `@vowen/utilities/paths/normalize` for cross-platform
*     string containment checks.
*/
/**
* Detect import cycles the planned rewrites introduce or make worse.
*
* Algorithm:
*
* 1. Build a module graph rooted at every planned file. Each node is a normalized,
*    extension-stripped absolute path. Edges are relative- specifier imports
*    resolved against the importer's directory.
* 2. For nodes that ARE plans, use `plan.newSource` as the source-of-truth (the
*    post-rewrite view). For other nodes referenced via edges, read the file on
*    disk + parse. Files that don't exist or fail to parse contribute no
*    outgoing edges, and the cycle search continues past them.
* 3. Run DFS from each plan node. Track a recursion stack of `(node, edge
*    specifier)` tuples. A revisit of any node currently on the stack means we
*    found a back-edge → cycle. Walk the stack to recover the path, surface it
*    as `detail`.
* 4. Cap the cycle-finding count per plan at 1 — we only need to report each
*    introduced cycle once, not every back-edge that participates in it.
*
* Why this matters: today's `primordials/array.ts` → `./map-set` → `./array`
* cycle would have been caught. The single-file self-import detector only sees
* `array.ts` → `./array`, not the indirect path through `map-set`.
*
* Performance: visited-set + memoized parse cache keeps the walk O(N+E) where N
* is the total reachable file count and E is the import-edge count. Plans are
* walked sequentially but parse results cache across them.
*/
function detectImportCycles(plans) {
	if (plans.length === 0) return [];
	const planByNode = /* @__PURE__ */ new Map();
	for (let i = 0, { length } = plans; i < length; i += 1) {
		const plan = plans[i];
		planByNode.set(nodeKey(plan.absPath), plan);
	}
	const edgeCache = /* @__PURE__ */ new Map();
	const findings = [];
	for (let i = 0, { length } = plans; i < length; i += 1) {
		const plan = plans[i];
		const startNode = nodeKey(plan.absPath);
		const cycle = dfsForCycle(startNode, nodeAbsForKey(startNode, plan.absPath), planByNode, edgeCache, [], /* @__PURE__ */ new Set(), /* @__PURE__ */ new Set());
		if (cycle) findings.push({
			kind: "cycle",
			file: plan.relPath,
			message: "rewrite introduced or extended an import cycle",
			detail: `cycle path: ${cycle.join(" → ")}`
		});
	}
	return findings;
}
/**
* Iterative DFS for a back-edge into the recursion stack. Returns the cycle
* path — a sequence of node keys ending at the back-edge target — or undefined
* if no cycle is found from this start.
*
* The walk is iterative rather than recursive because deep graphs would blow
* the call stack on pathological inputs. The state per frame is the node, its
* abs path, and an index into its outgoing-edges list.
*/
function dfsForCycle(start, startAbs, planByNode, edgeCache, stack, onStack, visited) {
	const frames = [];
	const enter = (node, abs) => {
		const edges = getOutgoingEdges(node, abs, planByNode, edgeCache);
		frames.push({
			node,
			abs,
			edges,
			edgeIndex: 0
		});
		stack.push({
			node,
			abs
		});
		onStack.add(node);
		visited.add(node);
	};
	const leave = () => {
		const frame = frames.pop();
		if (frame) {
			onStack.delete(frame.node);
			stack.pop();
		}
	};
	enter(start, startAbs);
	while (frames.length > 0) {
		const frame = frames[frames.length - 1];
		if (frame.edgeIndex >= frame.edges.length) {
			leave();
			continue;
		}
		const target = frame.edges[frame.edgeIndex];
		frame.edgeIndex += 1;
		if (onStack.has(target)) {
			const cyclePath = [];
			let started = false;
			for (let i = 0, { length } = stack; i < length; i += 1) {
				const entry = stack[i];
				if (entry.node === target) started = true;
				if (started) cyclePath.push(shortenForReport(entry.node));
			}
			cyclePath.push(shortenForReport(target));
			return cyclePath;
		}
		if (visited.has(target)) continue;
		enter(target, nodeAbsForKey(target, planByNode.get(target)?.absPath ?? target));
	}
}
/**
* Parse a TS/JS source string and return every relative `from` specifier in its
* `import` declarations. Throws on parse errors. Strips TypeScript types first
* (mode: 'strip') so positions stay aligned with the raw source.
*/
function extractImports(source, absPath) {
	const ext = path.extname(absPath);
	const parseSrc = ext === ".cts" || ext === ".mts" || ext === ".ts" || ext === ".tsx" ? stripTypeScriptTypes(source, { mode: "strip" }) : source;
	const ast = parse(parseSrc, {
		ecmaVersion: "latest",
		sourceType: "module",
		locations: false,
		ranges: false,
		allowImportExportEverywhere: true,
		allowAwaitOutsideFunction: true,
		allowHashBang: true
	});
	const specs = [];
	for (let i = 0, { length } = ast.body; i < length; i += 1) {
		const node = ast.body[i];
		if (node && (node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ImportDeclaration") && node.source && typeof node.source.value === "string") specs.push(node.source.value);
	}
	return specs;
}
/**
* Format a validation report for human reading. Used by the CLI when the batch
* is rejected.
*/
function formatValidationReport(findings) {
	if (findings.length === 0) return "";
	const lines = [`prim mod: validation rejected ${findings.length} planned rewrite(s):`, ""];
	for (let i = 0, { length } = findings; i < length; i += 1) {
		const f = findings[i];
		lines.push(`  [${f.kind}] ${f.file}`);
		lines.push(`    ${f.message}`);
		if (f.detail) lines.push(`    ${f.detail}`);
		lines.push("");
	}
	lines.push("No files were modified. Re-run with --no-validate to skip these checks");
	lines.push("(only when you know the rewrite is safe).");
	return lines.join("\n");
}
/**
* Compute the outgoing edges of a node — the relative imports it declares. For
* nodes that match a plan, use the plan's `newSource`. For other nodes, read
* the file on disk. Memoized via `edgeCache`.
*
* Returns an array of `{ targetNode, specifier }` entries. Non-relative
* specifiers (`node:fs`, `@vowen/utilities/...`) contribute no edges
* — they're external to the local graph.
*/
function getOutgoingEdges(node, abs, planByNode, edgeCache) {
	const cached = edgeCache.get(node);
	if (cached) return cached;
	let source;
	const plan = planByNode.get(node);
	if (plan) source = plan.newSource;
	else try {
		source = readFileSync(abs, "utf8");
	} catch {
		edgeCache.set(node, []);
		return [];
	}
	let imports;
	try {
		imports = extractImports(source, plan?.absPath ?? abs);
	} catch {
		edgeCache.set(node, []);
		return [];
	}
	const dir = path.dirname(abs);
	const targets = [];
	for (let i = 0, { length } = imports; i < length; i += 1) {
		const spec = imports[i];
		if (!isRelativeSpecifier(spec)) continue;
		const resolved = path.resolve(dir, spec);
		targets.push(stripExt(normalizePath(resolved)));
	}
	edgeCache.set(node, targets);
	return targets;
}
function isRelativeSpecifier(spec) {
	return spec.startsWith("./") || spec.startsWith("../");
}
/**
* Recover a usable absolute path for a node key. The DFS visits nodes by key
* (ext-stripped) but needs the actual on-disk path to read source. We probe the
* same set of extensions used elsewhere; first one that exists wins.
*
* `hint` is the original extension-bearing path for the starting plan — used
* as the preferred answer when the key matches.
*/
function nodeAbsForKey(node, hint) {
	if (stripExt(normalizePath(hint)) === node && (stripExt(hint) !== hint || existsSync(hint))) return hint;
	const exts = [
		".ts",
		".mts",
		".cts",
		".tsx",
		".js",
		".mjs",
		".cjs",
		".jsx"
	];
	for (let i = 0, { length } = exts; i < length; i += 1) {
		const candidate = `${node}${exts[i]}`;
		if (existsSync(candidate)) return candidate;
	}
	return node;
}
/**
* Build the module-graph node key for an absolute path. Two forms of the same
* file (`./foo`, `./foo.ts`) must collapse to one node, so we strip the
* extension. Also normalize to forward-slash so Windows + posix agree.
*/
function nodeKey(absPath) {
	return stripExt(normalizePath(absPath));
}
/**
* Render a node key as a short relative-style path for the cycle report. The
* full absolute path is noisy; the basename plus its parent dir is enough to
* identify the file in context.
*/
function shortenForReport(node) {
	const parts = node.split("/");
	if (parts.length <= 2) return node;
	return parts.slice(-2).join("/");
}
function stripExt(p) {
	return p.replace(/\.(?:cjs|cts|js|jsx|mjs|mts|ts|tsx)$/, "");
}
/**
* Run cross-batch validation on a set of planned rewrites. Returns an empty
* array on success; a non-empty array means the apply should abort.
*
* `primordialsRoot` is the optional directory containing per-leaf primordials
* files, given as an absolute path normalized to forward slashes. Used to
* recognize the source-of-truth files that should never be rewritten.
*/
function validateRewrites(plans, options = {}) {
	const findings = [];
	const normalizedRoot = options.primordialsRoot ? `${normalizePath(options.primordialsRoot)}/` : void 0;
	for (let i = 0, { length } = plans; i < length; i += 1) {
		const plan = plans[i];
		if (normalizedRoot && normalizePath(plan.absPath).startsWith(normalizedRoot)) {
			findings.push({
				kind: "inside-primordials-root",
				file: plan.relPath,
				message: "rewrite would touch a file inside the primordials source-of-truth root",
				detail: `primordials root: ${normalizedRoot}`
			});
			continue;
		}
		let imports;
		try {
			imports = extractImports(plan.newSource, plan.absPath);
		} catch (e) {
			findings.push({
				kind: "unparseable",
				file: plan.relPath,
				message: "rewritten file failed to parse",
				detail: e.message
			});
			continue;
		}
		const fileNoExt = stripExt(plan.absPath);
		for (let j = 0, { length: il } = imports; j < il; j += 1) {
			const spec = imports[j];
			if (!isRelativeSpecifier(spec)) continue;
			if (stripExt(normalizePath(path.resolve(path.dirname(plan.absPath), spec))) === normalizePath(fileNoExt)) findings.push({
				kind: "self-import",
				file: plan.relPath,
				message: "rewrite added a self-import",
				detail: `specifier: '${spec}'`
			});
		}
	}
	const cycleFindings = detectImportCycles(plans);
	for (let i = 0, { length } = cycleFindings; i < length; i += 1) findings.push(cycleFindings[i]);
	return findings;
}
export { validateRewrites as n, formatValidationReport as t };
