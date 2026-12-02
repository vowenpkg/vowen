#!/usr/bin/env node
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process$1 from "node:process";
import { n as getSmolPrimordial, t as uncurryThis } from "../chunks/uncurry-CpchMyQJ.mts";
// packages/pasta/src/stdio/stderr.mts
/**
* @file Standard error stream utilities. Provides utilities for writing to
*   stderr with formatting and control.
*/
const stderr = process$1.stderr;
/**
* Write text to stderr without adding a newline.
*
* @example
*   ;```ts
*   writeError('Downloading...')
*   // Later update progress
*   ```
*
* @param text - Text to write.
*/
function writeError(text) {
	stderr.write(text);
}
// packages/pasta/src/stdio/stdout.mts
/**
* @file Standard output stream utilities. Provides utilities for writing to
*   stdout with formatting and control.
*/
const stdout = process$1.stdout;
/**
* Write text to stdout without adding a newline.
*
* @example
*   ;```ts
*   write('Loading...')
*   // Later: clear and update
*   ```
*
* @param text - Text to write.
*/
function write(text) {
	stdout.write(text);
}
// packages/prim/src/metadata.mts
function buildCliManifest(parts) {
	return { ...parts };
}
function describeRequest(args) {
	return args.includes("--describe") ? args.includes("--json") ? "json" : "text" : void 0;
}
function renderDescribe(manifest, format) {
	return format === "json" ? JSON.stringify(manifest) + "\n" : manifest.description + "\n";
}
// packages/pasta/src/primordials/array.mts
/**
* @file Safe references to `Array`, typed-array, `ArrayBuffer`, `DataView`,
*   `Atomics`, and shared iterator-prototype primordials. `Array.fromAsync` and
*   `Array.prototype.with` are ES2024 / ES2023; the primordial captures the
*   live reference at module load so consumers never see a tampered global.
*/
const smolPrimordial$2 = getSmolPrimordial();
const ArrayCtor = Array;
smolPrimordial$2?.arrayIsArray;
Atomics.wait;
uncurryThis(Array.prototype.at);
uncurryThis(Array.prototype.concat);
uncurryThis(Array.prototype.copyWithin);
uncurryThis(Array.prototype.entries);
uncurryThis(Array.prototype.every);
uncurryThis(Array.prototype.fill);
uncurryThis(Array.prototype.filter);
uncurryThis(Array.prototype.find);
uncurryThis(Array.prototype.findIndex);
uncurryThis(Array.prototype.findLast);
uncurryThis(Array.prototype.findLastIndex);
uncurryThis(Array.prototype.flat);
uncurryThis(Array.prototype.flatMap);
uncurryThis(Array.prototype.forEach);
uncurryThis(Array.prototype.includes);
uncurryThis(Array.prototype.indexOf);
uncurryThis(Array.prototype.join);
uncurryThis(Array.prototype.keys);
uncurryThis(Array.prototype.lastIndexOf);
uncurryThis(Array.prototype.map);
uncurryThis(Array.prototype.pop);
uncurryThis(Array.prototype.push);
uncurryThis(Array.prototype.reduce);
uncurryThis(Array.prototype.reduceRight);
uncurryThis(Array.prototype.reverse);
uncurryThis(Array.prototype.shift);
uncurryThis(Array.prototype.slice);
uncurryThis(Array.prototype.some);
uncurryThis(Array.prototype.sort);
uncurryThis(Array.prototype.splice);
uncurryThis(Array.prototype.toLocaleString);
typeof Array.prototype.toReversed === "function" && uncurryThis(Array.prototype.toReversed);
typeof Array.prototype.toSorted === "function" && uncurryThis(Array.prototype.toSorted);
typeof Array.prototype.toSpliced === "function" && uncurryThis(Array.prototype.toSpliced);
uncurryThis(Array.prototype.toString);
uncurryThis(Array.prototype.unshift);
uncurryThis(Array.prototype.values);
typeof Array.prototype.with === "function" && uncurryThis(Array.prototype.with);
const anyIterator = (/* @__PURE__ */ new Map()).keys();
let iteratorLookup = Object.getPrototypeOf(anyIterator);
while (iteratorLookup && typeof iteratorLookup.next !== "function")
 /* c8 ignore next - Modern V8 puts Iterator.prototype one hop up the chain
so the first check already finds .next; the walk-further branch fires
only on hypothetical engines where the prototype layout differs. */
iteratorLookup = Object.getPrototypeOf(iteratorLookup);
const iteratorProto = iteratorLookup;
uncurryThis(iteratorProto.next);
typeof iteratorProto.return === "function" && uncurryThis(iteratorProto.return);
Error.captureStackTrace;
Error.prepareStackTrace;
(() => {
	const getter = Error.__lookupGetter__?.("stackTraceLimit");
	/* c8 ignore start */
	if (typeof getter === "function") return () => getter.call(Error);
	/* c8 ignore stop */
})();
// packages/pasta/src/primordials/math.mts
/**
* @file Safe references to `Math` constants and methods. Methods prefer the
*   smol fast-path (`node:smol-primordial`) when available — V8 Fast API typed
*   implementations TurboFan inlines into JIT'd callers. Constants stay as the
*   stock `Math.X` since they are pre-computed scalar values with no fast-path
*   benefit.
*/
const smolPrimordial$1 = getSmolPrimordial();
smolPrimordial$1?.mathAbs;
smolPrimordial$1?.mathAcos;
smolPrimordial$1?.mathAcosh;
smolPrimordial$1?.mathAsin;
smolPrimordial$1?.mathAsinh;
smolPrimordial$1?.mathAtan;
smolPrimordial$1?.mathAtan2;
smolPrimordial$1?.mathAtanh;
smolPrimordial$1?.mathCbrt;
smolPrimordial$1?.mathCeil;
smolPrimordial$1?.mathClz32;
smolPrimordial$1?.mathCos;
smolPrimordial$1?.mathCosh;
smolPrimordial$1?.mathExp;
smolPrimordial$1?.mathExpm1;
smolPrimordial$1?.mathFloor;
smolPrimordial$1?.mathFround;
smolPrimordial$1?.mathHypot;
smolPrimordial$1?.mathImul;
smolPrimordial$1?.mathLog;
smolPrimordial$1?.mathLog1p;
smolPrimordial$1?.mathLog2;
smolPrimordial$1?.mathLog10;
smolPrimordial$1?.mathPow;
smolPrimordial$1?.mathRound;
smolPrimordial$1?.mathSign;
smolPrimordial$1?.mathSin;
smolPrimordial$1?.mathSinh;
smolPrimordial$1?.mathSqrt;
smolPrimordial$1?.mathTan;
smolPrimordial$1?.mathTanh;
smolPrimordial$1?.mathTrunc;
// packages/pasta/src/primordials/number.mts
/**
* @file Safe references to `Number`, its constants, predicates, and parse
*   helpers. Predicates prefer the smol fast-path (`node:smol-primordial`);
*   static `parseFloat` / `parseInt` use the FastOneByteString-typed bindings
*   for ASCII inputs and fall back to stock `Number.parse*` otherwise.
*/
const smolPrimordial = getSmolPrimordial();
smolPrimordial?.numberIsFinite;
smolPrimordial?.numberIsInteger;
smolPrimordial?.numberIsNaN;
smolPrimordial?.numberIsSafeInteger;
smolPrimordial?.numberParseFloat;
smolPrimordial?.numberParseInt10;
uncurryThis(Number.prototype.toExponential);
uncurryThis(Number.prototype.toFixed);
uncurryThis(Number.prototype.toPrecision);
uncurryThis(Number.prototype.toString);
uncurryThis(Number.prototype.valueOf);
ArrayCtor.prototype.toReversed;
ArrayCtor.prototype.toSorted;
// packages/pasta/src/primordials/json.mts
const JSONStringify = JSON.stringify;
uncurryThis(Object.prototype.hasOwnProperty);
uncurryThis(Object.prototype.isPrototypeOf);
uncurryThis(Object.prototype.propertyIsEnumerable);
uncurryThis(Object.prototype.toString);
uncurryThis(Object.prototype.valueOf);
const objectProto = Object.prototype;
uncurryThis(objectProto.__defineGetter__);
uncurryThis(objectProto.__defineSetter__);
uncurryThis(objectProto.__lookupGetter__);
uncurryThis(objectProto.__lookupSetter__);
// packages/pasta/src/json/format.mts
/**
* Get default formatting for JSON files.
*
* @example
*   ;```typescript
*   const fmt = getDefaultFormatting()
*   // { indent: 2, newline: '\n' }
*   ```
*
* @returns Default formatting (2 spaces, LF line endings)
*/
function getDefaultFormatting() {
	return {
		indent: 2,
		newline: "\n"
	};
}
/**
* Stringify JSON with specific formatting. Applies indentation and line ending
* preferences.
*
* @example
*   ;```ts
*   stringifyWithFormatting({ key: 'value' }, { indent: 4, newline: '\r\n' })
*   // => '{\r\n    "key": "value"\r\n}\r\n'
*   ```
*
* @param content - Object to stringify.
* @param formatting - Formatting preferences: indent and newline.
*
* @returns Formatted JSON string with trailing newline
*/
function stringifyWithFormatting(content, formatting) {
	const { indent, newline } = formatting;
	const format = indent === void 0 || indent === null ? "  " : indent;
	const eol = newline === void 0 || newline === null ? "\n" : newline;
	return `${JSONStringify(content, void 0, format)}\n`.replace(/\n/g, () => eol);
}
// packages/prim/src/describe.mts
/**
* @file `prim` self-description surfaces: the human help text and the
*   machine-readable `--describe` manifest, kept beside each other so the two
*   views of the interface cannot drift apart unnoticed.
*/
const PRIM_VERSION = "0.1.0";
const HELP = `prim — audit & migrate JavaScript built-in usage to primordials

USAGE
  prim <command> [options]

COMMANDS
  audit                Find call sites where primordials apply.
                       Default: shows migration candidates AND surface
                       gaps. Filter with --coverage or --gaps.
  mod                  Rewrite call sites to use primordials. Dry-run
                       by default; pass --apply to write. .js only.
  lint                 Structural lint rules for primordials usage.
                       Currently: ctor-rename (constructor primordials
                       must be aliased \`<Name>: <Name>Ctor\`).
                       Exits 1 if violations are found.

COMMON OPTIONS
  --target <path>      Repo to audit (default: cwd).
  --dir <name>         Subdirectory to scan. Default \`dist\` for audit;
                       default \`src\` for mod and lint.
  --json               JSON output instead of human-readable text.
  --describe           What this tool does, one line. With --json, a
                       machine-readable command manifest.
  --help, -h           Show this help.

\`audit\` OPTIONS
  --coverage           Show only migration candidates.
  --gaps               Show only surface gaps.
                       (No flag = both.)
  --surface <path>     Explicit primordials source file (overrides the
                       default sibling/installed lookup). Use this to
                       audit against Node's
                       lib/internal/per_context/primordials.js or any
                       other primordials-shaped source.

\`mod\` OPTIONS
  --apply              Actually write file changes. Without this, runs
                       as a dry-run and prints the diff summary only.
  --include-guessed    Also rewrite prototype-method calls where the
                       receiver type was guessed from the identifier
                       name. Off by default — these need manual review.
  --no-validate        Skip the cross-batch validation pass (self-imports,
                       writes inside the primordials root, unparseable
                       output). ON by default — opt out only when you know
                       the rewrite is safe and the validator is being too
                       conservative. Bypassing has caused real install
                       breaks; the default is the safer choice.
  --diff               In dry-run mode, render a unified line-diff per
                       file after the summary so you can review the
                       exact rewrites before passing --apply. No-op
                       when --apply is set or no rewrites are planned.
  --surface <path>     Explicit primordials source file (same as audit).

\`lint\` OPTIONS
  --primordials-source <name>  (repeatable) Identifier or require()
                       specifier to treat as a primordials-shaped source.
                       Defaults: \`primordials\`,
                       \`internal/vowen/primordials\`,
                       \`internal/vowen/safe-references\`,
                       \`safe-references\`.

EXAMPLES
  # See migration candidates + surface gaps in src/:
  prim audit --target . --dir src

  # Only the gaps (what's missing from vowen-utilities's primordials):
  prim audit --target ../sibling-repo --gaps

  # Only the migration candidates (what we could rewrite today):
  prim audit --target . --dir dist --coverage

  # Dry-run a codemod over the source tree:
  prim mod --target . --dir src

  # Apply for real (only after reviewing the dry-run):
  prim mod --target . --dir src --apply

  # Lint additions for ctor-rename violations:
  prim lint --target additions/source-patched --dir lib
`;
const MANIFEST = buildCliManifest({
	name: "prim",
	version: PRIM_VERSION,
	description: "Audit and migrate JavaScript built-in usage to primordials, and lint primordials style",
	commands: [
		{
			name: "audit",
			description: "Find call sites where primordials apply: migration candidates and surface gaps",
			flags: [
				{
					name: "coverage",
					type: "boolean",
					default: false,
					description: "Show only migration candidates"
				},
				{
					name: "gaps",
					type: "boolean",
					default: false,
					description: "Show only surface gaps"
				},
				{
					name: "surface",
					type: "string",
					description: "Explicit primordials source file"
				}
			]
		},
		{
			name: "mod",
			description: "Rewrite call sites to use primordials; dry-run unless --apply",
			flags: [
				{
					name: "apply",
					type: "boolean",
					default: false,
					description: "Write file changes instead of dry-running"
				},
				{
					name: "diff",
					type: "boolean",
					default: false,
					description: "Render a unified diff per planned rewrite"
				},
				{
					name: "include-guessed",
					type: "boolean",
					default: false,
					description: "Also rewrite receiver-type-guessed prototype calls"
				},
				{
					name: "surface",
					type: "string",
					description: "Explicit primordials source file"
				}
			]
		},
		{
			name: "lint",
			description: "Structural lint rules for primordials usage",
			flags: [{
				name: "primordials-source",
				type: "string",
				description: "Identifier or require() specifier treated as a primordials-shaped source; repeatable"
			}]
		}
	],
	flags: [
		{
			name: "target",
			type: "string",
			description: "Repo to audit; defaults to cwd"
		},
		{
			name: "dir",
			type: "string",
			description: "Subdirectory to scan; audit defaults to dist, mod and lint to src"
		},
		{
			name: "json",
			type: "boolean",
			default: false,
			description: "Output as JSON"
		},
		{
			name: "describe",
			type: "boolean",
			default: false,
			description: "Print what this tool does and exit; with --json, a machine-readable command manifest"
		},
		{
			name: "help",
			type: "boolean",
			short: "h",
			default: false,
			description: "Show help"
		}
	]
});
/**
* The `{describe, help}` JSON envelope for a `--json` request with no
* command-specific result to report: `prim --describe --json` (either
* order), or bare `prim --json` with no command. Deliberately minimal — the
* full command/flag manifest is what plain `--describe --json` used to dump;
* this is the vowen-runner-shaped self-description instead, so a caller
* scripting against `prim --json` gets the same two fields every vowen
* script answers with.
*/
function renderDescribeHelpJson() {
	return stringifyWithFormatting({
		describe: MANIFEST.description,
		help: HELP
	}, getDefaultFormatting());
}
// packages/prim/src/cli.mts
/**
* @file `prim` CLI entry point. Subcommands: audit — find call sites where
*   primordials apply. Shows both migration candidates (covered) and surface
*   gaps (gap) by default. Filter with `--coverage` or `--gaps` to narrow
*   output. mod — rewrite call sites to use primordials. Dry-run by default;
*   `--apply` to write. .js/.mjs/.cjs/.jsx only. lint — structural lint rules
*   for primordials usage. Currently: ctor-rename (constructor primordials must
*   be aliased `<Name>: <Name>Ctor` when destructured from `primordials` or any
*   configured primordials-shaped source). Exits 1 if violations are found.
*   Common flags: --target <path> The repo to audit. Defaults to cwd. --dir
*   <name> Subdirectory to scan inside the target. Defaults to `dist`. Use
*   `src` to scan source instead. --json Emit JSON instead of human-readable
*   text. --help, -h Print help and exit. `audit`-only flags (filter the
*   unified findings list): --coverage Show only call sites covered by an
*   existing primordial, the migration candidates. --gaps Show only call sites
*   whose primordial doesn't exist yet, the surface-expansion candidates. Both
*   omitted = both shown. `audit`/`mod`-only flag: --surface <path> Explicit
*   primordials source file. Overrides the default sibling/installed lookup.
*   `mod`-only flags: --apply Actually write file changes; the default is
*   dry-run. --include-guessed Also rewrite prototype-method calls where the
*   receiver type was guessed from the identifier name (e.g. `arr.map(fn)` →
*   ArrayPrototypeMap). Off by default — requires manual review. `lint`-only
*   flag: --primordials-source <name> (repeatable) Identifier or require()
*   specifier to treat as a primordials-shaped source. Defaults: `primordials`,
*   `internal/vowen/primordials`,
*   `internal/vowen/safe-references`, `safe-references`.
*/
const COMMANDS = /* @__PURE__ */ new Set([
	"audit",
	"lint",
	"mod"
]);
function failCli(msg) {
	writeError(`prim: ${msg}\n`);
	process$1.exit(1);
}
function validateCommand(command) {
	if (!COMMANDS.has(command)) failCli(`unknown command: ${command}\n\n${HELP}`);
	return command;
}
async function runCli(argv) {
	if (printRequestedHelp(argv)) return;
	if (argv[0] && !argv[0].startsWith("-") && !COMMANDS.has(argv[0])) validateCommand(argv[0]);
	const { HELP_REQUESTED, parseArgs } = await import("../chunks/options-DaLVe4qI.mts");
	let parsed;
	try {
		parsed = parseArgs({ args: argv });
	} catch (e) {
		failCli(`${e.message}\n\n${HELP}`);
	}
	if (parsed === HELP_REQUESTED) {
		write(HELP);
		return;
	}
	if (!parsed || parsed.command === void 0) {
		if (parsed?.describe) write(parsed.json ? renderDescribeHelpJson() : MANIFEST.description + "\n");
		else write(parsed?.json ? renderDescribeHelpJson() : HELP);
		return;
	}
	const values = {
		target: parsed.target,
		dir: parsed.dir,
		json: parsed.json,
		coverage: parsed.coverage,
		gaps: parsed.gaps,
		surface: parsed.surface,
		apply: parsed.apply,
		diff: parsed.diff,
		"include-guessed": parsed.includeGuessed,
		"no-validate": parsed.noValidate,
		"primordials-source": parsed.primordialSources
	};
	const command = validateCommand(parsed.command);
	const targetArg = values.target ?? ".";
	const dirDefault = command === "audit" ? "dist" : "src";
	const dirArg = values.dir ?? dirDefault;
	const json = values.json;
	const targetRoot = path.resolve(targetArg);
	if (!existsSync(targetRoot)) failCli(`target not found: ${targetRoot}`);
	const scanDir = path.join(targetRoot, dirArg);
	if (!existsSync(scanDir)) failCli(`${path.basename(targetRoot)}: \`${dirArg}/\` not found. Run \`pnpm run build\` in the target first, or pass \`--dir src\`.`);
	if (command === "lint") {
		await runLintCommand();
		return;
	}
	const { loadPrimordialsSurface, parseExports } = await import("../chunks/surface-C1yzqRgQ.mts").then((n) => n.i);
	let surface;
	try {
		surface = loadPrimordialsSurface(targetRoot, values.surface);
	} catch (e) {
		failCli(e.message);
	}
	if (command === "mod") {
		await runModCommand();
		return;
	}
	if (command === "audit") {
		await runAuditCommand();
		return;
	}
	async function runLintCommand() {
		const [{ lintSource }, { reportLint }] = await Promise.all([import("../chunks/lint-CxGcoejQ.mts").then((n) => n.r), import("../chunks/report-BkdV74GY.mts")]);
		const primordialSources = values["primordials-source"];
		const findings = lintSource({
			targetRoot,
			scanDir,
			primordialSources: Array.isArray(primordialSources) ? primordialSources.length > 0 ? primordialSources : void 0 : primordialSources ? [primordialSources] : void 0
		});
		reportLint(findings, json, path.basename(targetRoot));
		if (findings.length > 0) process$1.exitCode = 1;
	}
	async function runModCommand() {
		const [{ applyCodemod }, { reportMod }] = await Promise.all([import("../chunks/codemod-CYyKI46S.mts").then((n) => n.n), import("../chunks/report-BkdV74GY.mts")]);
		const localPrimordialsPath = findLocalPrimordials(scanDir) || surface.source;
		let importStyle;
		if (localPrimordialsPath) {
			if (isSplitPrimordials(localPrimordialsPath)) importStyle = {
				kind: "esm",
				specifier: () => "",
				splitByLeaf: {
					exportToLeaf: parseExports(localPrimordialsPath).exportToLeaf,
					leafSpecifier: (absFile, leaf) => {
						const fileDir = path.dirname(absFile);
						let rel = path.relative(fileDir, path.join(localPrimordialsPath, leaf));
						if (!rel.startsWith("./") && !rel.startsWith("../")) rel = "./" + rel;
						return rel;
					}
				}
			};
			else importStyle = {
				kind: "esm",
				specifier: (absFile) => {
					const fileDir = path.dirname(absFile);
					let rel = path.relative(fileDir, localPrimordialsPath);
					if (!rel.startsWith("./") && !rel.startsWith("../")) rel = "./" + rel;
					return rel;
				}
			};
		}
		reportMod(await applyCodemod({
			aiDisambiguate: false,
			apply: values.apply,
			exported: surface.exports,
			...importStyle ? { importStyle } : {},
			includeGuessed: values["include-guessed"],
			...localPrimordialsPath ? { localPrimordialsPath } : {},
			nullable: surface.nullable,
			scanDir,
			targetRoot,
			validate: !values["no-validate"]
		}), json, values.apply, values.diff);
	}
	async function runAuditCommand() {
		const [{ auditDirectory }, { report }] = await Promise.all([import("../chunks/audit-Yq9Q2zqq.mts").then((n) => n.n), import("../chunks/report-BkdV74GY.mts")]);
		const findings = await auditDirectory({
			aiDisambiguate: false,
			exported: surface.exports,
			scanDir,
			targetRoot
		});
		const wantCoverage = values.coverage || !values.gaps;
		const wantGaps = values.gaps || !values.coverage;
		let filtered = findings;
		if (!wantCoverage) filtered = filtered.filter((f) => f.kind !== "covered" && f.kind !== "redeclaration");
		if (!wantGaps) filtered = filtered.filter((f) => f.kind !== "gap");
		const mode = auditReportMode(values.coverage, values.gaps);
		const parseFailureFiles = findings.parseFailureFiles ?? [];
		const stripFailureFiles = findings.stripFailureFiles ?? [];
		report(filtered, json, path.basename(targetRoot), mode, parseFailureFiles, stripFailureFiles);
		if (!json) {
			const totalSkipped = parseFailureFiles.length + stripFailureFiles.length;
			if (totalSkipped > 0) {
				writeError(`prim: warning — ${totalSkipped} file(s) skipped and excluded from findings. Audit is incomplete.\n`);
				if (parseFailureFiles.length > 0) {
					writeError(`  parse-failed (${parseFailureFiles.length}):\n`);
					for (let i = 0, { length } = parseFailureFiles; i < length; i += 1) writeError(`    ${parseFailureFiles[i]}\n`);
				}
				if (stripFailureFiles.length > 0) {
					writeError(`  ts-strip-failed (${stripFailureFiles.length}):\n`);
					for (let i = 0, { length } = stripFailureFiles; i < length; i += 1) writeError(`    ${stripFailureFiles[i]}\n`);
				}
			}
		}
	}
}
const PRIMORDIALS_FILE_EXTS = [
	".cjs",
	".cts",
	".js",
	".mjs",
	".mts",
	".ts"
];
/**
* Walk up from `scanDir` looking for a sibling
* `primordials.{ts,mts,cts,js,mjs,cjs}` file, OR a `primordials/` directory
* containing per-leaf files (`primordials/array.ts`, `primordials/string.ts`,
* etc. — the split-surface layout vowen-utilities uses today). Returns the
* absolute path to the file or directory, or `undefined` if neither is found
* within the scan root.
*
* The codemod uses this to decide whether to insert relative-path imports (when
* the project owns primordials) vs. the package-name specifier (when consuming
* `@vowen/utilities`).
*
* Search order: scanDir itself, then a single level up. Beyond that we assume
* any primordials.* found is unrelated (avoid drifting up to a monorepo-root
* primordials owned by a sibling package).
*/
function findLocalPrimordials(scanDir) {
	const candidates = [scanDir, path.dirname(scanDir)];
	for (let i = 0, { length: dl } = candidates; i < dl; i++) {
		const dir = candidates[i];
		for (let j = 0, { length: el } = PRIMORDIALS_FILE_EXTS; j < el; j++) {
			const candidate = path.join(dir, `primordials${PRIMORDIALS_FILE_EXTS[j]}`);
			if (existsSync(candidate)) return candidate;
		}
		const dirCandidate = path.join(dir, "primordials");
		if (existsSync(dirCandidate) && statSync(dirCandidate).isDirectory()) {
			const entries = readdirSync(dirCandidate, { withFileTypes: true });
			for (let j = 0, { length: el } = entries; j < el; j++) {
				const entry = entries[j];
				if (entry.isFile() && PRIMORDIALS_FILE_EXTS.includes(path.extname(entry.name))) return dirCandidate;
			}
		}
	}
}
/**
* Returns true when `localPrimordialsPath` points at a directory of per-leaf
* primordials files, which is the split-surface layout that vowen-utilities
* uses; false when it's the legacy single-file shape.
*
* Callers use this to choose between top-level `specifier` (single-file) and
* `splitByLeaf` (directory) import wiring.
*/
function isSplitPrimordials(localPrimordialsPath) {
	try {
		return statSync(localPrimordialsPath).isDirectory();
	} catch {
		return false;
	}
}
function printRequestedHelp(argv) {
	const describeKind = describeRequest(argv);
	if (describeKind) {
		write(describeKind === "json" ? renderDescribeHelpJson() : renderDescribe(MANIFEST, describeKind));
		return true;
	}
	if (argv.length === 0 || argv[0] === "help" || argv.includes("--help") || argv.includes("-h")) {
		write(argv.includes("--json") ? renderDescribeHelpJson() : HELP);
		return true;
	}
	return false;
}
function auditReportMode(coverage, gaps) {
	return coverage && !gaps ? "coverage" : gaps && !coverage ? "gaps" : "audit";
}
// packages/prim/bin/prim.mts
(async () => {
	try {
		await runCli(process.argv.slice(2));
	} catch (error) {
		console.error("Vowen primordials: " + (error instanceof Error ? error.message : String(error)));
		process.exitCode = 1;
	}
})();
export { writeError as n, write as t };
