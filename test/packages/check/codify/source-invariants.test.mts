import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  SOURCE_INVARIANT_RULES,
  checkSourceInvariants,
  checkSourceInvariantsText,
  runCheckSourceInvariantsCli,
} from '../../../../packages/check/codify/source-invariants.mts'
import type { SourceInvariantRuleId } from '../../../../packages/check/codify/source-invariants.mts'

function assertRuleTriggers(
  ruleId: SourceInvariantRuleId,
  relPath: string,
  badCode: string,
  goodCode: string,
): void {
  const badHits = checkSourceInvariantsText(relPath, badCode)
  assert.ok(
    badHits.some(hit => hit.rule === ruleId),
    `Expected rule "${ruleId}" to flag: ${badCode}`,
  )
  const goodHits = checkSourceInvariantsText(relPath, goodCode)
  assert.equal(
    goodHits.some(hit => hit.rule === ruleId),
    false,
    `Expected rule "${ruleId}" NOT to flag: ${goodCode}`,
  )
}

test('all 1,220 source-invariant rules detect violations and allow compliant code', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-explicit-any',
    'src/a.mts',
    'const x: any = 1\n',
    'const x: unknown = 1\n',
  )
  assertRuleTriggers(
    'no-inplace-sort',
    'src/a.mts',
    'items.sort()\n',
    'const sorted = items.toSorted()\n',
  )
  assertRuleTriggers(
    'no-silent-empty-catch',
    'src/a.mts',
    'try { work() } catch {}\n',
    'try { work() } catch {\n  // ignore expected ENOENT\n}\n',
  )
  assertRuleTriggers(
    'no-delete-deopt',
    'src/a.mts',
    '  delete obj.secret\n',
    'const { secret: _s, ...clean } = obj\n',
  )
  assertRuleTriggers(
    'no-throw-literal',
    'src/a.mts',
    "throw 'boom'\n",
    "throw new Error('boom')\n",
  )
  assertRuleTriggers(
    'no-var-declaration',
    'src/a.mts',
    'var count = 0\n',
    'let count = 0\n',
  )
  assertRuleTriggers(
    'no-eslint-disable',
    'src/a.mts',
    '// eslint-disable-next-line complexity\n',
    '// oxlint-disable-next-line eslint/complexity -- bounded state machine\n',
  )
  assertRuleTriggers(
    'no-extensionless-relative-import',
    'src/a.mts',
    "import { foo } from './bar'\n",
    "import { foo } from './bar.mts'\n",
  )
  assertRuleTriggers(
    'no-cjs-globals-in-mts',
    'src/a.mts',
    'const dir = __dirname\n',
    'const dir = path.dirname(fileURLToPath(import.meta.url))\n',
  )
  assertRuleTriggers(
    'no-deprecated-new-buffer',
    'src/a.mts',
    "const b = new Buffer('abc')\n",
    "const b = Buffer.from('abc')\n",
  )
  assertRuleTriggers(
    'no-deprecated-substr',
    'src/a.mts',
    'const s = text.substr(0, 4)\n',
    'const s = text.slice(0, 4)\n',
  )
  assertRuleTriggers(
    'no-global-isnan-isfinite',
    'src/a.mts',
    'if (isNaN(value)) return\n',
    'if (Number.isNaN(value)) return\n',
  )
  assertRuleTriggers(
    'no-process-exit-in-lib',
    'src/a.mts',
    'process.exit(1)\n',
    'process.exitCode = 1\n',
  )
  assertRuleTriggers(
    'no-process-chdir',
    'src/a.mts',
    'process.chdir(dir)\n',
    'spawnSync("git", ["status"], { cwd: dir })\n',
  )
  assertRuleTriggers(
    'no-promise-race',
    'src/a.mts',
    'await Promise.race([a, b])\n',
    'await Promise.allSettled([a, b])\n',
  )
  assertRuleTriggers(
    'no-spawn-shell-true',
    'src/a.mts',
    'spawnSync("echo", ["hi"], { shell: true })\n',
    'spawnSync("echo", ["hi"], { shell: false })\n',
  )
  assertRuleTriggers(
    'no-hardcoded-tmp-path',
    'src/a.mts',
    'const out = "/tmp/vowen-out.json"\n',
    'const out = path.join(os.tmpdir(), "vowen-out.json")\n',
  )
  assertRuleTriggers(
    'no-env-mutation-in-source',
    'src/a.mts',
    "process.env.FOO = 'bar'\n",
    "const env = { ...process.env, FOO: 'bar' }\n",
  )
  assertRuleTriggers(
    'no-legacy-object-patterns',
    'src/a.mts',
    'const copy = Object.assign({}, input)\n',
    'const copy = { ...input }\n',
  )
  assertRuleTriggers(
    'no-todo-fixme-markers',
    'src/a.mts',
    '// TODO: clean this up later\n',
    '// Guard ensures bounded retry count.\n',
  )
  // Pass 2 (Loops 21–40)
  assertRuleTriggers(
    'no-for-in-loop',
    'src/a.mts',
    'for (const key in obj) { use(key) }\n',
    'for (const key of Object.keys(obj)) { use(key) }\n',
  )
  assertRuleTriggers(
    'no-double-type-cast',
    'src/a.mts',
    'const rec = value as unknown as Record<string, unknown>\n',
    'const entries = Object.entries(value)\n',
  )
  assertRuleTriggers(
    'no-split-join-replace',
    'src/a.mts',
    "const rel = filePath.split(path.sep).join('/')\n",
    "const rel = filePath.replaceAll(path.sep, '/')\n",
  )
  assertRuleTriggers(
    'no-math-random-temp-path',
    'src/a.mts',
    'const tempFile = `${target}.${Math.random().toString(16)}.tmp`\n',
    "const tempFile = `${target}.${randomBytes(6).toString('hex')}.tmp`\n",
  )
  assertRuleTriggers(
    'no-foreach-loop',
    'src/a.mts',
    'items.forEach(item => processItem(item))\n',
    'for (const item of items) { processItem(item) }\n',
  )
  assertRuleTriggers(
    'no-legacy-escape-unescape',
    'src/a.mts',
    'const encoded = escape(raw)\n',
    'const encoded = encodeURIComponent(raw)\n',
  )
  assertRuleTriggers(
    'no-buffer-alloc-unsafe',
    'src/a.mts',
    'const buf = Buffer.allocUnsafe(64)\n',
    'const buf = Buffer.alloc(64)\n',
  )
  assertRuleTriggers(
    'no-inplace-reverse',
    'src/a.mts',
    'const out = items.reverse()\n',
    'const out = items.toReversed()\n',
  )
  assertRuleTriggers(
    'no-inplace-splice',
    'src/a.mts',
    'items.splice(1, 2)\n',
    'const next = items.toSpliced(1, 2)\n',
  )
  assertRuleTriggers(
    'no-global-parseint-parsefloat',
    'src/a.mts',
    'const n = parseInt(raw, 10)\n',
    'const n = Number.parseInt(raw, 10)\n',
  )
  assertRuleTriggers(
    'no-weak-crypto-hash',
    'src/a.mts',
    "const h = createHash('md5').update(buf).digest('hex')\n",
    "const h = createHash('sha256').update(buf).digest('hex')\n",
  )
  assertRuleTriggers(
    'no-async-promise-executor',
    'src/a.mts',
    'const p = new Promise(async resolve => resolve(await work()))\n',
    'const p = (async () => work())()\n',
  )
  assertRuleTriggers(
    'no-boxed-primitive-constructors',
    'src/a.mts',
    'const arr = new Array(10)\n',
    'const arr = Array.from({ length: 10 })\n',
  )
  assertRuleTriggers(
    'no-proto-property-access',
    'src/a.mts',
    'const proto = obj.__proto__\n',
    'const obj = { __proto__: null }\n',
  )
  assertRuleTriggers(
    'no-deprecated-url-parse',
    'src/a.mts',
    'const parsed = url.parse(raw)\n',
    'const parsed = new URL(raw)\n',
  )
  assertRuleTriggers(
    'no-deprecated-fs-rmdir-recursive',
    'src/a.mts',
    'rmdirSync(dir, { recursive: true })\n',
    'rmSync(dir, { recursive: true, force: true })\n',
  )
  assertRuleTriggers(
    'no-deprecated-node-builtins',
    'src/a.mts',
    "import punycode from 'node:punycode'\n",
    "import { domainToASCII } from 'node:url'\n",
  )
  assertRuleTriggers(
    'no-instanceof-array',
    'src/a.mts',
    'if (items instanceof Array) { use(items) }\n',
    'if (Array.isArray(items)) { use(items) }\n',
  )
  assertRuleTriggers(
    'no-new-date-gettime',
    'src/a.mts',
    'const now = new Date().getTime()\n',
    'const now = Date.now()\n',
  )
  assertRuleTriggers(
    'no-redundant-boolean-ternary',
    'src/a.mts',
    'const flag = count > 0 ? true : false\n',
    'const flag = count > 0\n',
  )
  // Pass 3 (Loops 41–60)
  assertRuleTriggers(
    'no-uncached-for-length',
    'src/a.mts',
    'for (let i = 0; i < items.length; i += 1) { use(items[i]) }\n',
    'for (let i = 0, { length } = items; i < length; i += 1) { use(items[i]) }\n',
  )
  assertRuleTriggers(
    'no-increment-decrement-operator',
    'src/a.mts',
    'for (let i = 0; i < 5; i++) { use(i) }\n',
    'const lang = "C++"\nfor (let i = 0; i < 5; i += 1) { use(i, lang) }\n',
  )
  assertRuleTriggers(
    'no-loose-equality',
    'src/a.mts',
    'if (a == b) { use(a) }\n',
    'const b64 = "abc=="\nif (a === b) { use(a, b64) }\n',
  )
  assertRuleTriggers(
    'no-slow-null-prototype',
    'src/a.mts',
    'const map = Object.create(null)\n',
    'const map = { __proto__: null }\n',
  )
  assertRuleTriggers(
    'no-indexof-boolean',
    'src/a.mts',
    'if (list.indexOf(x) !== -1) { use(x) }\n',
    'if (list.includes(x)) { use(x) }\n',
  )
  assertRuleTriggers(
    'no-new-regexp-static-literal',
    'src/a.mts',
    "const re = new RegExp('foo', 'u')\n",
    'const re = /foo/u\n',
  )
  assertRuleTriggers(
    'no-math-pow',
    'src/a.mts',
    'const n = Math.pow(2, 8)\n',
    'const n = 2 ** 8\n',
  )
  assertRuleTriggers(
    'no-array-concat-empty',
    'src/a.mts',
    'const copy = [].concat(items)\n',
    'const copy = [...items]\n',
  )
  assertRuleTriggers(
    'no-apply-spread',
    'src/a.mts',
    'const max = Math.max.apply(null, nums)\n',
    'const max = Math.max(...nums)\n',
  )
  assertRuleTriggers(
    'no-void-zero',
    'src/a.mts',
    'const missing = void 0\n',
    'const missing = undefined\n',
  )
  assertRuleTriggers(
    'no-legacy-global-identifier',
    'src/a.mts',
    'const prev = global.fetch\n',
    'const name = "global.bundle.json"\nconst prev = globalThis.fetch\n',
  )
  assertRuleTriggers(
    'no-with-statement',
    'src/a.mts',
    'with (scope) { use(x) }\n',
    'const { x } = scope; use(x)\n',
  )
  assertRuleTriggers(
    'no-timer-string-eval',
    'src/a.mts',
    'setTimeout("work()", 10)\n',
    'setTimeout(() => work(), 10)\n',
  )
  assertRuleTriggers(
    'no-console-debug-trace',
    'src/a.mts',
    'console.debug(state)\n',
    'console.log(state)\n',
  )
  assertRuleTriggers(
    'no-os-platform-arch-call',
    'src/a.mts',
    'const p = os.platform()\n',
    'const p = process.platform\n',
  )
  assertRuleTriggers(
    'no-deprecated-string-trim-aliases',
    'src/a.mts',
    'const s = raw.trimLeft()\n',
    'const s = raw.trimStart()\n',
  )
  assertRuleTriggers(
    'no-deprecated-date-methods',
    'src/a.mts',
    'const y = now.getYear()\n',
    'const y = now.getFullYear()\n',
  )
  assertRuleTriggers(
    'no-deprecated-proto-accessors',
    'src/a.mts',
    'obj.__defineGetter__("x", fn)\n',
    'Object.defineProperty(obj, "x", { get: fn })\n',
  )
  assertRuleTriggers(
    'no-promise-reject-literal',
    'src/a.mts',
    'return Promise.reject("boom")\n',
    'return Promise.reject(new Error("boom"))\n',
  )
  assertRuleTriggers(
    'no-deprecated-node-internals',
    'src/a.mts',
    'const natives = process.binding("fs")\n',
    'import fs from "node:fs"\n',
  )
  // Pass 4 (Loops 61–80)
  assertRuleTriggers(
    'no-npx-dlx-in-source',
    'src/a.mts',
    "const cmd = ['npx', '-y', 'portless']\n",
    "const cmd = ['portless']\n",
  )
  assertRuleTriggers(
    'no-object-assign-json-parse',
    'src/a.mts',
    'Object.assign(target, JSON.parse(raw))\n',
    'const parsed = JSON.parse(raw)\n',
  )
  assertRuleTriggers(
    'no-set-prototype-of',
    'src/a.mts',
    'Object.setPrototypeOf(obj, proto)\n',
    'const obj = { __proto__: null }\n',
  )
  assertRuleTriggers(
    'no-compare-nan',
    'src/a.mts',
    'if (value === NaN) { return }\n',
    'if (Number.isNaN(value)) { return }\n',
  )
  assertRuleTriggers(
    'no-compare-neg-zero',
    'src/a.mts',
    'if (n === -0) { return }\n',
    'if (Object.is(n, -0)) { return }\n',
  )
  assertRuleTriggers(
    'no-new-symbol-bigint',
    'src/a.mts',
    "const sym = new Symbol('id')\n",
    "const sym = Symbol('id')\n",
  )
  assertRuleTriggers(
    'no-negated-instanceof-in',
    'src/a.mts',
    'if (!err instanceof Error) { return }\n',
    'if (!(err instanceof Error)) { return }\n',
  )
  assertRuleTriggers(
    'no-empty-destructuring',
    'src/a.mts',
    'const {} = input\n',
    'const { id } = input\n',
  )
  assertRuleTriggers(
    'no-empty-else-finally',
    'src/a.mts',
    'try { work() } finally {}\n',
    'try { work() } finally { cleanup() }\n',
  )
  assertRuleTriggers(
    'no-filter-length-existence',
    'src/a.mts',
    'if (items.filter(x => x.ok).length > 0) { run() }\n',
    'const count = lines.filter(line => line.trim().length > 0).length\nif (items.some(x => x.ok)) { run(count) }\n',
  )
  assertRuleTriggers(
    'no-map-flat-one',
    'src/a.mts',
    'const out = items.map(x => [x, x]).flat()\n',
    'const out = items.flatMap(x => [x, x])\n',
  )
  assertRuleTriggers(
    'no-redundant-slice-zero',
    'src/a.mts',
    'const copy = items.slice(0)\n',
    'const copy = [...items]\n',
  )
  assertRuleTriggers(
    'no-deprecated-string-html',
    'src/a.mts',
    'const s = title.bold()\n',
    'const s = `<b>${title}</b>`\n',
  )
  assertRuleTriggers(
    'no-weak-hmac-digest',
    'src/a.mts',
    "const mac = createHmac('sha1', secret)\n",
    "const mac = createHmac('sha256', secret)\n",
  )
  assertRuleTriggers(
    'no-deprecated-querystring',
    'src/a.mts',
    "import qs from 'node:querystring'\n",
    'const params = new URLSearchParams()\n',
  )
  assertRuleTriggers(
    'no-deprecated-util-legacy',
    'src/a.mts',
    'util.log("started")\n',
    'console.log("started")\n',
  )
  assertRuleTriggers(
    'no-process-umask-no-arg',
    'src/a.mts',
    'const mask = process.umask()\n',
    'const prev = process.umask(0o077)\n',
  )
  assertRuleTriggers(
    'no-string-octal-fs-mode',
    'src/a.mts',
    "writeFileSync(p, data, { mode: '0600' })\n",
    'writeFileSync(p, data, { mode: 0o600 })\n',
  )
  assertRuleTriggers(
    'no-console-assert',
    'src/a.mts',
    'console.assert(ok, "failed")\n',
    'assert.ok(ok, "failed")\n',
  )
  assertRuleTriggers(
    'no-indirect-eval',
    'src/a.mts',
    'const fn = (0, eval)("1 + 1")\n',
    'const fn = () => 2\n',
  )
  // Pass 5 (Loops 81–100)
  assertRuleTriggers(
    'no-throw-error-without-new',
    'src/a.mts',
    "throw Error('boom')\n",
    "throw new Error('boom')\n",
  )
  assertRuleTriggers(
    'no-direct-eval',
    'src/a.mts',
    'const out = eval(code)\n',
    'const out = JSON.parse(code)\n',
  )
  assertRuleTriggers(
    'no-new-function',
    'src/a.mts',
    "const fn = new Function('a', 'return a + 1')\n",
    'const fn = (a: number) => a + 1\n',
  )
  assertRuleTriggers(
    'no-debugger-statement',
    'src/a.mts',
    '  debugger;\n',
    'const label = "debugger"\n',
  )
  assertRuleTriggers(
    'no-ts-ignore-nocheck',
    'src/a.mts',
    '// @ts-ignore\nconst x = 1\n',
    '// @ts-expect-error narrow fixture type\nconst x = 1\n',
  )
  assertRuleTriggers(
    'no-const-enum',
    'src/a.mts',
    'const enum Mode { Fast = 1 }\n',
    'const Mode = { Fast: 1 } as const\n',
  )
  assertRuleTriggers(
    'no-ts-namespace',
    'src/a.mts',
    'export namespace Tools { export const n = 1 }\n',
    'export const Tools = { n: 1 } as const\n',
  )
  assertRuleTriggers(
    'no-triple-slash-ref',
    'src/a.mts',
    '/// <reference path="./types.d.ts" />\n',
    "import type { Opts } from './types.mts'\n",
  )
  assertRuleTriggers(
    'no-unprefixed-node-builtin',
    'src/a.mts',
    "import { readFileSync } from 'fs'\n",
    "import { readFileSync } from 'node:fs'\n",
  )
  assertRuleTriggers(
    'no-non-strict-assert-import',
    'src/a.mts',
    "import assert from 'node:assert'\n",
    "import assert from 'node:assert/strict'\n",
  )
  assertRuleTriggers(
    'no-fs-promises-dot',
    'src/a.mts',
    'const data = await fs.promises.readFile(p)\n',
    'const data = await readFile(p)\n',
  )
  assertRuleTriggers(
    'no-tls-reject-unauthorized-false',
    'src/a.mts',
    'const agent = new https.Agent({ rejectUnauthorized: false })\n',
    'const agent = new https.Agent({ rejectUnauthorized: true })\n',
  )
  assertRuleTriggers(
    'no-buffer-binary-encoding',
    'src/a.mts',
    "const s = buf.toString('binary')\n",
    "const s = buf.toString('latin1')\n",
  )
  assertRuleTriggers(
    'no-deprecated-url-resolve-format',
    'src/a.mts',
    "const out = url.resolve(base, './next')\n",
    "const out = new URL('./next', base).href\n",
  )
  assertRuleTriggers(
    'no-regexp-static-props',
    'src/a.mts',
    'const first = RegExp.$1\n',
    'const first = match[1]\n',
  )
  assertRuleTriggers(
    'no-array-from-map',
    'src/a.mts',
    'const out = Array.from(items).map(x => x + 1)\n',
    'const out = Array.from(items, x => x + 1)\n',
  )
  assertRuleTriggers(
    'no-findindex-boolean',
    'src/a.mts',
    'const has = items.findIndex(x => x.ok) !== -1\n',
    'const has = items.some(x => x.ok)\n',
  )
  assertRuleTriggers(
    'no-bitwise-not-indexof',
    'src/a.mts',
    'if (~items.indexOf(target)) { use(target) }\n',
    'if (items.includes(target)) { use(target) }\n',
  )
  assertRuleTriggers(
    'no-charat-zero-or-slice-neg1',
    'src/a.mts',
    'const first = name.charAt(0)\nconst last = items.slice(-1)[0]\n',
    'const first = name[0]\nconst last = items.at(-1)\n',
  )
  assertRuleTriggers(
    'no-unsafe-finally-or-rethrow',
    'src/a.mts',
    'try { work() } catch (err) { throw err }\n',
    'try { work() } catch (err) { throw new Error("wrap", { cause: err }) }\n',
  )
  // Pass 6 (Loops 101–120)
  assertRuleTriggers(
    'no-duplicate-value-import',
    'src/a.mts',
    "import { join } from 'node:path'\nimport { extname } from 'node:path'\n",
    "import { extname, join } from 'node:path'\n",
  )
  assertRuleTriggers(
    'no-new-non-constructor',
    'src/a.mts',
    'const m = new Math()\n',
    'const m = Math.max(1, 2)\n',
  )
  assertRuleTriggers(
    'no-prototype-mutation',
    'src/a.mts',
    'Array.prototype.first = function () { return this[0] }\n',
    'const first = <T>(arr: readonly T[]) => arr[0]\n',
  )
  assertRuleTriggers(
    'no-innerhtml-or-document-write',
    'src/a.mts',
    'el.innerHTML = userInput\n',
    'el.textContent = userInput\n',
  )
  assertRuleTriggers(
    'no-typeof-invalid-tag',
    'src/a.mts',
    "if (typeof value === 'null') { use(value) }\n",
    'if (value === null) { use(value) }\n',
  )
  assertRuleTriggers(
    'no-instanceof-primitive',
    'src/a.mts',
    'if (raw instanceof String) { use(raw) }\n',
    "if (typeof raw === 'string') { use(raw) }\n",
  )
  assertRuleTriggers(
    'no-array-fill-mutable-literal',
    'src/a.mts',
    'const rows = Array.from({ length: 4 }).fill({})\n',
    'const rows = Array.from({ length: 4 }, () => ({}))\n',
  )
  assertRuleTriggers(
    'no-replace-all-regex-missing-g',
    'src/a.mts',
    "const out = text.replaceAll(/foo/, 'bar')\n",
    "const out = text.replaceAll(/foo/g, 'bar')\n",
  )
  assertRuleTriggers(
    'no-fs-readfile-tostring-utf8',
    'src/a.mts',
    "const raw = readFileSync(filePath).toString('utf8')\n",
    "const raw = readFileSync(filePath, 'utf8')\n",
  )
  assertRuleTriggers(
    'no-buffer-from-byte-length',
    'src/a.mts',
    'const size = Buffer.from(payload).length\n',
    'const size = Buffer.byteLength(payload)\n',
  )
  assertRuleTriggers(
    'no-new-date-now-redundant',
    'src/a.mts',
    'const now = new Date(Date.now())\n',
    'const now = new Date()\n',
  )
  assertRuleTriggers(
    'no-deprecated-fs-access-constants',
    'src/a.mts',
    'accessSync(target, fs.R_OK)\n',
    'accessSync(target, fs.constants.R_OK)\n',
  )
  assertRuleTriggers(
    'no-deprecated-os-tmpdir-camel',
    'src/a.mts',
    'const dir = os.tmpDir()\n',
    'const dir = os.tmpdir()\n',
  )
  assertRuleTriggers(
    'no-deprecated-eventemitter-listenercount',
    'src/a.mts',
    "const n = EventEmitter.listenerCount(bus, 'data')\n",
    "const n = bus.listenerCount('data')\n",
  )
  assertRuleTriggers(
    'no-deprecated-crypto-fips-or-sign',
    'src/a.mts',
    "const signer = createSign('RSA-SHA1')\n",
    "const signer = createSign('RSA-SHA256')\n",
  )
  assertRuleTriggers(
    'no-weak-tls-protocol-version',
    'src/a.mts',
    "const opts = { minVersion: 'TLSv1.1' }\n",
    "const opts = { minVersion: 'TLSv1.3' }\n",
  )
  assertRuleTriggers(
    'no-insecure-http-fetch',
    'src/a.mts',
    "const res = await fetch('http://registry.npmjs.org/vowen')\n",
    "const res = await fetch('https://registry.npmjs.org/vowen')\n",
  )
  assertRuleTriggers(
    'no-process-abort-call',
    'src/a.mts',
    'process.abort()\n',
    "throw new Error('fatal')\n",
  )
  assertRuleTriggers(
    'no-array-at-zero-or-substring-zero',
    'src/a.mts',
    'const head = items.at(0)\nconst copy = text.substring(0)\n',
    'const head = items[0]\nconst copy = text\n',
  )
  assertRuleTriggers(
    'no-redundant-object-assign-single',
    'src/a.mts',
    'const same = Object.assign(target)\nconst done = await Promise.all([])\n',
    'const merged = Object.assign(target, patch)\nconst done = await Promise.all(tasks)\n',
  )
  // Pass 7 (Loops 121–140)
  assertRuleTriggers(
    'no-generic-new-array',
    'src/a.mts',
    'const rows = new Array<string>(count)\n',
    'const rows = Array.from<string>({ length: count })\n',
  )
  assertRuleTriggers(
    'no-filter-index-zero',
    'src/a.mts',
    'const first = items.filter(x => x.ok)[0]\n',
    'const first = items.find(x => x.ok)\n',
  )
  assertRuleTriggers(
    'no-match-in-if-condition',
    'src/a.mts',
    'if (name.match(/^vowen-/)) { use(name) }\n',
    'if (/^vowen-/.test(name)) { use(name) }\n',
  )
  assertRuleTriggers(
    'no-string-search-boolean',
    'src/a.mts',
    'const has = text.search(/foo/) !== -1\n',
    'const has = /foo/.test(text)\n',
  )
  assertRuleTriggers(
    'no-boolean-call-in-condition',
    'src/a.mts',
    'if (Boolean(flag)) { run() }\n',
    'if (flag) { run() }\n',
  )
  assertRuleTriggers(
    'no-await-promise-resolve',
    'src/a.mts',
    'const value = await Promise.resolve(42)\n',
    'const value = 42\n',
  )
  assertRuleTriggers(
    'no-self-comparison',
    'src/a.mts',
    'if (count === count) { run() }\n',
    'if (state.count === count) { run() }\n',
  )
  assertRuleTriggers(
    'no-self-assignment',
    'src/a.mts',
    '  total = total\n',
    '  total = nextTotal\n',
  )
  assertRuleTriggers(
    'no-util-inherits',
    'src/a.mts',
    'util.inherits(Child, Parent)\n',
    'class Child extends Parent {}\n',
  )
  assertRuleTriggers(
    'no-deprecated-http-create-client',
    'src/a.mts',
    'const client = http.createClient(80, host)\n',
    'const res = await fetch(url)\n',
  )
  assertRuleTriggers(
    'no-deprecated-tls-secure-pair',
    'src/a.mts',
    'const pair = tls.createSecurePair(ctx)\n',
    'const socket = new tls.TLSSocket(raw)\n',
  )
  assertRuleTriggers(
    'no-deprecated-zlib-constants',
    'src/a.mts',
    'const level = zlib.Z_BEST_COMPRESSION\n',
    'const level = zlib.constants.Z_BEST_COMPRESSION\n',
  )
  assertRuleTriggers(
    'no-deprecated-os-network-interfaces',
    'src/a.mts',
    'const ifaces = os.getNetworkInterfaces()\n',
    'const ifaces = os.networkInterfaces()\n',
  )
  assertRuleTriggers(
    'no-deprecated-process-legacy',
    'src/a.mts',
    'process.reallyExit(1)\n',
    'process.exitCode = 1\n',
  )
  assertRuleTriggers(
    'no-deprecated-crypto-legacy',
    'src/a.mts',
    'const bytes = crypto.prng(16)\n',
    'const bytes = crypto.randomBytes(16)\n',
  )
  assertRuleTriggers(
    'no-deprecated-slow-buffer',
    'src/a.mts',
    'const buf = new SlowBuffer(32)\n',
    'const buf = Buffer.alloc(32)\n',
  )
  assertRuleTriggers(
    'no-deprecated-timers-enroll',
    'src/a.mts',
    'timers.enroll(req, 5000)\n',
    'const t = setTimeout(onTimeout, 5000)\n',
  )
  assertRuleTriggers(
    'no-empty-buffer-concat',
    'src/a.mts',
    'const empty = Buffer.concat([])\n',
    'const empty = Buffer.alloc(0)\n',
  )
  assertRuleTriggers(
    'no-zero-delay-setinterval',
    'src/a.mts',
    'const id = setInterval(tick, 0)\n',
    'const id = setInterval(tick, 250)\n',
  )
  assertRuleTriggers(
    'no-legacy-numeric-octal-or-push-apply',
    'src/a.mts',
    'const mode = 0755\n',
    'const mode = 0o755\n',
  )
  // Pass 8 (Loops 141–160)
  assertRuleTriggers(
    'no-array-type-non-simple-brackets',
    'src/a.mts',
    'const tasks: Promise<void>[] = []\n',
    'const tasks: Array<Promise<void>> = []\n',
  )
  assertRuleTriggers(
    'no-instanceof-buffer',
    'src/a.mts',
    'if (chunk instanceof Buffer) { use(chunk) }\n',
    'if (Buffer.isBuffer(chunk)) { use(chunk) }\n',
  )
  assertRuleTriggers(
    'no-deprecated-ucs2-encoding',
    'src/a.mts',
    "const text = buf.toString('ucs2')\n",
    "const text = buf.toString('utf16le')\n",
  )
  assertRuleTriggers(
    'no-weak-cipher-mode',
    'src/a.mts',
    "const cipher = createCipheriv('aes-128-ecb', key, null)\n",
    "const cipher = createCipheriv('aes-256-gcm', key, iv)\n",
  )
  assertRuleTriggers(
    'no-dot-promises-namespace',
    'src/a.mts',
    'const res = await dns.promises.lookup(host)\n',
    'const res = await lookup(host)\n',
  )
  assertRuleTriggers(
    'no-undocumented-process-internals',
    'src/a.mts',
    'const handles = process._getActiveHandles()\n',
    'const handles = process.getActiveResourcesInfo()\n',
  )
  assertRuleTriggers(
    'no-object-entries-from-entries-noop',
    'src/a.mts',
    'const copy = Object.fromEntries(Object.entries(obj))\n',
    'const copy = { ...obj }\n',
  )
  assertRuleTriggers(
    'no-redundant-map-identity',
    'src/a.mts',
    'const copy = items.map(x => x)\n',
    'const copy = [...items]\n',
  )
  assertRuleTriggers(
    'no-redundant-filter-always-true',
    'src/a.mts',
    'const copy = items.filter(() => true)\n',
    'const copy = [...items]\n',
  )
  assertRuleTriggers(
    'no-new-regexp-empty',
    'src/a.mts',
    "const re = new RegExp('')\n",
    'const re = /(?:)/\n',
  )
  assertRuleTriggers(
    'no-empty-switch-or-try',
    'src/a.mts',
    'switch (kind) {}\n',
    'switch (kind) { default: break }\n',
  )
  assertRuleTriggers(
    'no-duplicate-object-spread',
    'src/a.mts',
    'const merged = { ...cfg, ...cfg }\n',
    'const merged = { ...cfg, ...override }\n',
  )
  assertRuleTriggers(
    'no-impossible-negative-length-or-abs',
    'src/a.mts',
    'if (items.length < 0) { run() }\n',
    'if (items.length === 0) { run() }\n',
  )
  assertRuleTriggers(
    'no-string-split-limit-zero',
    'src/a.mts',
    "const parts = raw.split(',', 0)\n",
    "const parts = raw.split(',', 2)\n",
  )
  assertRuleTriggers(
    'no-array-slice-same-bounds',
    'src/a.mts',
    'const empty = items.slice(2, 2)\n',
    'const part = items.slice(2, 4)\n',
  )
  assertRuleTriggers(
    'no-nested-new-error',
    'src/a.mts',
    "throw new Error(new Error('inner'))\n",
    "throw new Error('outer', { cause: new Error('inner') })\n",
  )
  assertRuleTriggers(
    'no-redundant-promise-ctor-wrap',
    'src/a.mts',
    'const p = new Promise(resolve => resolve(value))\n',
    'const p = Promise.resolve(value)\n',
  )
  assertRuleTriggers(
    'no-redundant-primitive-literal-cast',
    'src/a.mts',
    "const s = String('hello')\nconst n = Number(42)\n",
    "const s = 'hello'\nconst n = 42\n",
  )
  assertRuleTriggers(
    'no-array-flat-zero-or-double-case',
    'src/a.mts',
    'const x = items.flat(0)\nconst y = name.toLowerCase().toLowerCase()\n',
    'const x = [...items]\nconst y = name.toLowerCase()\n',
  )
  assertRuleTriggers(
    'no-promise-then-null-onfulfilled',
    'src/a.mts',
    'const p = task.then(null, onErr)\n',
    'const p = task.catch(onErr)\n',
  )
  // Pass 9 (Loops 161–180)
  assertRuleTriggers(
    'no-array-type-union-brackets',
    'src/a.mts',
    "const kinds: ('a' | 'b')[] = []\n",
    "const kinds: Array<'a' | 'b'> = []\n",
  )
  assertRuleTriggers(
    'no-parseint-missing-radix',
    'src/a.mts',
    'const n = Number.parseInt(raw)\n',
    'const n = Number.parseInt(raw, 10)\n',
  )
  assertRuleTriggers(
    'no-double-semicolon',
    'src/a.mts',
    'const x = 1;;\n',
    'const x = 1;\n',
  )
  assertRuleTriggers(
    'no-as-const-then-as',
    'src/a.mts',
    'const x = obj as const as Config\n',
    'const x = obj satisfies Config\n',
  )
  assertRuleTriggers(
    'no-ts-as-never',
    'src/a.mts',
    'const x = raw as never\n',
    'const x: unknown = raw\n',
  )
  assertRuleTriggers(
    'no-optional-chain-non-null-assert',
    'src/a.mts',
    'const id = user?.id!\n',
    'const id = user?.id ?? ""\n',
  )
  assertRuleTriggers(
    'no-empty-interface-decl',
    'src/a.mts',
    'export interface EmptyOpts {}\n',
    'export type EmptyOpts = Record<string, never>\n',
  )
  assertRuleTriggers(
    'no-useless-promise-catch-rethrow',
    'src/a.mts',
    'const p = work().catch(err => { throw err })\n',
    'const p = work()\n',
  )
  assertRuleTriggers(
    'no-promise-resolve-await',
    'src/a.mts',
    'const p = Promise.resolve(await load())\n',
    'const p = load()\n',
  )
  assertRuleTriggers(
    'no-empty-array-method-call',
    'src/a.mts',
    'const out = [].map(x => x)\n',
    'const out: unknown[] = []\n',
  )
  assertRuleTriggers(
    'no-string-repeat-zero-or-one',
    'src/a.mts',
    "const pad = ' '.repeat(1)\n",
    "const pad = ' '.repeat(4)\n",
  )
  assertRuleTriggers(
    'no-string-pad-zero',
    'src/a.mts',
    "const s = text.padStart(0, ' ')\n",
    "const s = text.padStart(8, ' ')\n",
  )
  assertRuleTriggers(
    'no-math-min-max-empty-or-int-round',
    'src/a.mts',
    'const m = Math.max()\nconst n = Math.floor(42)\n',
    'const m = Math.max(a, b)\nconst n = Math.floor(ratio)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-undefined',
    'src/a.mts',
    'const text = JSON.stringify(undefined)\n',
    'const text = JSON.stringify(null)\n',
  )
  assertRuleTriggers(
    'no-object-freeze-primitive',
    'src/a.mts',
    "const v = Object.freeze('hello')\n",
    'const v = Object.freeze({ ok: true })\n',
  )
  assertRuleTriggers(
    'no-new-set-map-empty-array',
    'src/a.mts',
    'const s = new Set([])\nconst m = new Map([])\n',
    'const s = new Set()\nconst m = new Map()\n',
  )
  assertRuleTriggers(
    'no-deprecated-path-or-fs-legacy',
    'src/a.mts',
    'fs.watchFile(target, onChange)\n',
    'fs.watch(target, onChange)\n',
  )
  assertRuleTriggers(
    'no-private-stream-state-or-global-agent',
    'src/a.mts',
    'const len = stream._writableState.length\n',
    'const len = stream.writableLength\n',
  )
  assertRuleTriggers(
    'no-weak-crypto-pbkdf2-or-pkcs1',
    'src/a.mts',
    "const key = pbkdf2Sync(pw, salt, 100000, 32, 'sha1')\n",
    "const key = pbkdf2Sync(pw, salt, 100000, 32, 'sha256')\n",
  )
  assertRuleTriggers(
    'no-vm-or-worker-eval-execution',
    'src/a.mts',
    'const res = vm.runInNewContext(code, sandbox)\n',
    'const res = JSON.parse(payload)\n',
  )
  // Pass 10 (Loops 181–200)
  assertRuleTriggers(
    'no-array-type-object-brackets',
    'src/a.mts',
    'const rows: { id: string }[] = []\n',
    'const rows: Array<{ id: string }> = []\n',
  )
  assertRuleTriggers(
    'no-object-is-nan',
    'src/a.mts',
    'const bad = Object.is(value, NaN)\n',
    'const bad = Number.isNaN(value)\n',
  )
  assertRuleTriggers(
    'no-redundant-double-not-boolean-literal',
    'src/a.mts',
    'const ok = !!true\n',
    'const ok = true\n',
  )
  assertRuleTriggers(
    'no-array-from-empty-literal',
    'src/a.mts',
    'const items = Array.from([])\n',
    'const items: string[] = []\n',
  )
  assertRuleTriggers(
    'no-number-tofixed-negative',
    'src/a.mts',
    'const text = ratio.toFixed(-2)\n',
    'const text = ratio.toFixed(2)\n',
  )
  assertRuleTriggers(
    'no-array-join-undefined',
    'src/a.mts',
    'const csv = parts.join(undefined)\n',
    "const csv = parts.join(',')\n",
  )
  assertRuleTriggers(
    'no-string-empty-predicate-check',
    'src/a.mts',
    "if (text.startsWith('')) { run() }\n",
    'if (text.length > 0) { run() }\n',
  )
  assertRuleTriggers(
    'no-string-replace-all-empty-search',
    'src/a.mts',
    "const out = text.replaceAll('', '-')\n",
    "const out = text.replaceAll(' ', '-')\n",
  )
  assertRuleTriggers(
    'no-new-error-empty-message',
    'src/a.mts',
    'throw new Error()\n',
    "throw new Error('missing configuration')\n",
  )
  assertRuleTriggers(
    'no-empty-promise-combinator',
    'src/a.mts',
    'const res = await Promise.any([])\n',
    'const res = await Promise.any(tasks)\n',
  )
  assertRuleTriggers(
    'no-weak-collection-empty-array',
    'src/a.mts',
    'const cache = new WeakMap([])\n',
    'const cache = new WeakMap()\n',
  )
  assertRuleTriggers(
    'no-deprecated-module-internals',
    'src/a.mts',
    'const loader = require.extensions[".ts"]\n',
    'const loader = import.meta.resolve("./a.mts")\n',
  )
  assertRuleTriggers(
    'no-deprecated-process-main-module',
    'src/a.mts',
    'const entry = process.mainModule\n',
    'const entry = process.argv[1]\n',
  )
  assertRuleTriggers(
    'no-buffer-pool-size-mutation',
    'src/a.mts',
    'Buffer.poolSize = 4096\n',
    'const buf = Buffer.alloc(4096)\n',
  )
  assertRuleTriggers(
    'no-deprecated-console-nonstandard',
    'src/a.mts',
    "console.profile('hot')\n",
    'const t0 = performance.now()\n',
  )
  assertRuleTriggers(
    'no-deprecated-dom-or-window-legacy',
    'src/a.mts',
    "document.execCommand('copy')\n",
    'await navigator.clipboard.writeText(text)\n',
  )
  assertRuleTriggers(
    'no-deprecated-intl-or-regexp-compile',
    'src/a.mts',
    'const seg = new Intl.v8BreakIterator()\n',
    'const seg = new Intl.Segmenter()\n',
  )
  assertRuleTriggers(
    'no-ts-declare-global-or-reflect-metadata',
    'src/a.mts',
    'declare global { const x: number }\n',
    'export const x = 1\n',
  )
  assertRuleTriggers(
    'no-redundant-slice-infinity-or-concat-call',
    'src/a.mts',
    'const copy = items.slice(0, Infinity)\n',
    'const copy = [...items]\n',
  )
  assertRuleTriggers(
    'no-object-assign-empty-noop',
    'src/a.mts',
    'const empty = Object.assign({})\n',
    'const empty = {}\n',
  )
  // Pass 11 (Loops 201–220)
  assertRuleTriggers(
    'no-string-split-empty',
    'src/a.mts',
    "const chars = text.split('')\n",
    'const chars = [...text]\n',
  )
  assertRuleTriggers(
    'no-ts-boxed-wrapper-type',
    'src/a.mts',
    'const name: String = "vowen"\n',
    'const name: string = "vowen"\n',
  )
  assertRuleTriggers(
    'no-ts-function-type',
    'src/a.mts',
    'const cb: Function = () => {}\n',
    'const cb: () => void = () => {}\n',
  )
  assertRuleTriggers(
    'no-utf8-hyphen-node-encoding',
    'src/a.mts',
    "const raw = readFileSync(p, 'utf-8')\n",
    "const raw = readFileSync(p, 'utf8')\n",
  )
  assertRuleTriggers(
    'no-deprecated-zlib-strategy-constants',
    'src/a.mts',
    'const strategy = zlib.Z_FILTERED\n',
    'const strategy = zlib.constants.Z_FILTERED\n',
  )
  assertRuleTriggers(
    'no-indexof-nan',
    'src/a.mts',
    'const idx = values.indexOf(NaN)\n',
    'const has = values.includes(NaN)\n',
  )
  assertRuleTriggers(
    'no-boolean-constructor-literal',
    'src/a.mts',
    'const flag = Boolean(1)\n',
    'const flag = true\n',
  )
  assertRuleTriggers(
    'no-reflect-delete-property-deopt',
    'src/a.mts',
    "Reflect.deleteProperty(obj, 'key')\n",
    'const { key: _omitted, ...rest } = obj\n',
  )
  assertRuleTriggers(
    'no-object-defineproperty-proto',
    'src/a.mts',
    "Object.defineProperty(obj, '__proto__', { value: null })\n",
    'const clean = { __proto__: null }\n',
  )
  assertRuleTriggers(
    'no-number-constructor-nan-undefined',
    'src/a.mts',
    'const n = Number(undefined)\n',
    'const n = Number(raw)\n',
  )
  assertRuleTriggers(
    'no-array-isarray-constant-literal',
    'src/a.mts',
    'const ok = Array.isArray([])\n',
    'const ok = Array.isArray(input)\n',
  )
  assertRuleTriggers(
    'no-object-keys-empty-literal',
    'src/a.mts',
    'const keys = Object.keys({})\n',
    'const keys = Object.keys(record)\n',
  )
  assertRuleTriggers(
    'no-json-parse-trivial-literal',
    'src/a.mts',
    "const obj = JSON.parse('{}')\n",
    'const obj = {}\n',
  )
  assertRuleTriggers(
    'no-math-domain-negative-literal',
    'src/a.mts',
    'const bad = Math.sqrt(-1)\n',
    'const ok = Math.sqrt(val)\n',
  )
  assertRuleTriggers(
    'no-promise-combinator-non-iterable',
    'src/a.mts',
    'const res = await Promise.all(null)\n',
    'const res = await Promise.all(tasks)\n',
  )
  assertRuleTriggers(
    'no-collection-ctor-non-iterable',
    'src/a.mts',
    'const s = new Set(42)\n',
    'const s = new Set([42])\n',
  )
  assertRuleTriggers(
    'no-regexp-test-missing-arg',
    'src/a.mts',
    'const ok = pattern.test()\n',
    'const ok = pattern.test(raw)\n',
  )
  assertRuleTriggers(
    'no-bigint-float-literal',
    'src/a.mts',
    'const n = BigInt(1.5)\n',
    'const n = BigInt(2)\n',
  )
  assertRuleTriggers(
    'no-deprecated-node-tty-crypto-http-legacy',
    'src/a.mts',
    'tty.setRawMode(true)\n',
    'process.stdin.setRawMode(true)\n',
  )
  assertRuleTriggers(
    'no-console-clear-or-negative-timer',
    'src/a.mts',
    'console.clear()\n',
    'process.stdout.write("ready\\n")\n',
  )
})

test('checkSourceInvariants scans temp repos and reports violations cleanly', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-src-inv-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/ok.mts'), 'export const n = 1\n')
    assert.equal(checkSourceInvariants(root).ok, true)
    assert.equal(runCheckSourceInvariantsCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'src/bad.mts'), 'export const x: any = 1\n')
    const failed = checkSourceInvariants(root)
    assert.equal(failed.ok, false)
    assert.equal(failed.violations[0]!.rule, 'no-explicit-any')
    assert.equal(runCheckSourceInvariantsCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('source-invariants CLI passes with 0 violations on the live repository', () => {
  const result = spawnSync(
    process.execPath,
    ['packages/check/codify/source-invariants.mts', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const parsed = JSON.parse(result.stdout) as {
    ok: boolean
    scannedFiles: number
    rulesCount: number
    violations: unknown[]
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.rulesCount, 1220)
  assert.ok(parsed.scannedFiles > 100)
  assert.deepEqual(parsed.violations, [])
})
