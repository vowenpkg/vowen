import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SOURCE_INVARIANT_RULES,
  checkSourceInvariantsText,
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

test('Pass 12 (Loops 221–240) Node 26 FS/Buffer/Path/Stream/Process rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-deprecated-fs-lstat-empty-cb',
    'src/a.mts',
    'fs.lstat(target, () => { done() })\n',
    'const st = lstatSync(target)\n',
  )
  assertRuleTriggers(
    'no-deprecated-fs-open-octal-string',
    'src/a.mts',
    "fs.open(file, 'w+', '0600', cb)\n",
    "fs.open(file, 'w+', 0o600, cb)\n",
  )
  assertRuleTriggers(
    'no-deprecated-fs-unwatch-file',
    'src/a.mts',
    'fs.unwatchFile(target)\n',
    'watcher.close()\n',
  )
  assertRuleTriggers(
    'no-fs-read-write-ascii-encoding',
    'src/a.mts',
    "const raw = readFileSync(p, 'ascii')\n",
    "const raw = readFileSync(p, 'utf8')\n",
  )
  assertRuleTriggers(
    'no-buffer-from-empty-string',
    'src/a.mts',
    "const empty = Buffer.from('')\n",
    'const empty = Buffer.alloc(0)\n',
  )
  assertRuleTriggers(
    'no-buffer-alloc-zero-fill',
    'src/a.mts',
    'const empty = Buffer.alloc(0, 1)\n',
    'const empty = Buffer.alloc(0)\n',
  )
  assertRuleTriggers(
    'no-buffer-compare-self',
    'src/a.mts',
    'const cmp = Buffer.compare(buf, buf)\n',
    'const cmp = Buffer.compare(left, right)\n',
  )
  assertRuleTriggers(
    'no-buffer-equals-self',
    'src/a.mts',
    'const same = buf.equals(buf)\n',
    'const same = left.equals(right)\n',
  )
  assertRuleTriggers(
    'no-path-join-empty-only',
    'src/a.mts',
    'const p = path.join()\n',
    "const p = path.join(dir, 'file.mts')\n",
  )
  assertRuleTriggers(
    'no-path-resolve-empty-only',
    'src/a.mts',
    'const cwd = path.resolve()\n',
    'const cwd = process.cwd()\n',
  )
  assertRuleTriggers(
    'no-path-join-empty-string-only',
    'src/a.mts',
    "const p = path.join('')\n",
    "const p = '.'\n",
  )
  assertRuleTriggers(
    'no-deprecated-stream-base-ctor',
    'src/a.mts',
    'const s = new stream.Stream()\n',
    'const s = new Transform()\n',
  )
  assertRuleTriggers(
    'no-negative-max-listeners',
    'src/a.mts',
    'emitter.setMaxListeners(-1)\n',
    'emitter.setMaxListeners(0)\n',
  )
  assertRuleTriggers(
    'no-spawn-windows-hide-false',
    'src/a.mts',
    "spawnSync('git', ['status'], { windowsHide: false })\n",
    "spawnSync('git', ['status'], { windowsHide: true })\n",
  )
  assertRuleTriggers(
    'no-process-kill-magic-sigkill',
    'src/a.mts',
    'child.kill(9)\n',
    "child.kill('SIGKILL')\n",
  )
  assertRuleTriggers(
    'no-os-set-priority-mutate',
    'src/a.mts',
    'os.setPriority(0, 10)\n',
    'const prio = os.getPriority(0)\n',
  )
  assertRuleTriggers(
    'no-process-umask-string-arg',
    'src/a.mts',
    "process.umask('077')\n",
    'process.umask(0o077)\n',
  )
  assertRuleTriggers(
    'no-process-exitcode-non-finite',
    'src/a.mts',
    'process.exitCode = NaN\n',
    'process.exitCode = 1\n',
  )
  assertRuleTriggers(
    'no-util-debuglog-empty-section',
    'src/a.mts',
    "const dbg = util.debuglog('')\n",
    "const dbg = util.debuglog('vowen')\n",
  )
  assertRuleTriggers(
    'no-readline-clearline-invalid-dir',
    'src/a.mts',
    'readline.clearLine(process.stdout, 2)\n',
    'readline.clearLine(process.stdout, 0)\n',
  )
})

test('Pass 13 (Loops 241–260) Security, Crypto, TLS, HTTP & Supply-Chain rules trigger accurately', () => {
  assertRuleTriggers(
    'no-crypto-timing-safe-equal-self',
    'src/a.mts',
    'const ok = timingSafeEqual(sig, sig)\n',
    'const ok = timingSafeEqual(expected, actual)\n',
  )
  assertRuleTriggers(
    'no-crypto-random-bytes-zero',
    'src/a.mts',
    'const nonce = randomBytes(0)\n',
    'const nonce = randomBytes(16)\n',
  )
  assertRuleTriggers(
    'no-crypto-scrypt-low-cost',
    'src/a.mts',
    'const dk = scryptSync(pw, salt, 32, { N: 1024 })\n',
    'const dk = scryptSync(pw, salt, 32, { N: 16384 })\n',
  )
  assertRuleTriggers(
    'no-crypto-pbkdf2-low-iterations',
    'src/a.mts',
    "const dk = pbkdf2Sync(pw, salt, 1000, 32, 'sha256')\n",
    "const dk = pbkdf2Sync(pw, salt, 100000, 32, 'sha256')\n",
  )
  assertRuleTriggers(
    'no-crypto-weak-key-size',
    'src/a.mts',
    "generateKeyPairSync('rsa', { modulusLength: 1024 })\n",
    "generateKeyPairSync('rsa', { modulusLength: 2048 })\n",
  )
  assertRuleTriggers(
    'no-crypto-zero-iv-literal',
    'src/a.mts',
    "createCipheriv('aes-256-gcm', key, Buffer.alloc(12))\n",
    "createCipheriv('aes-256-gcm', key, randomBytes(12))\n",
  )
  assertRuleTriggers(
    'no-crypto-weak-rsa-oaep-hash',
    'src/a.mts',
    "publicEncrypt({ key, oaepHash: 'sha1' }, data)\n",
    "publicEncrypt({ key, oaepHash: 'sha256' }, data)\n",
  )
  assertRuleTriggers(
    'no-tls-check-server-identity-noop',
    'src/a.mts',
    'const opts = { checkServerIdentity: () => undefined }\n',
    'const opts = { servername: host }\n',
  )
  assertRuleTriggers(
    'no-url-embedded-credentials',
    'src/a.mts',
    "const url = 'https://admin:secret@registry.example.com/pkg'\n",
    "const url = 'https://registry.example.com/pkg'\n",
  )
  assertRuleTriggers(
    'no-cors-wildcard-with-credentials',
    'src/a.mts',
    "const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Credentials': 'true' }\n",
    "const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' }\n",
  )
  assertRuleTriggers(
    'no-sql-template-interpolation',
    'src/a.mts',
    'db.query(`SELECT * FROM users WHERE id = ${id}`)\n',
    "db.query('SELECT * FROM users WHERE id = $1', [id])\n",
  )
  assertRuleTriggers(
    'no-shell-command-curl-pipe-sh',
    'src/a.mts',
    "const cmd = 'curl -fsSL https://example.com/install.sh | sh'\n",
    "const cmd = 'curl -fsSL -o install.sh https://example.com/install.sh'\n",
  )
  assertRuleTriggers(
    'no-npm-ignore-scripts-false',
    'src/a.mts',
    "const args = ['install', '--ignore-scripts=false']\n",
    "const args = ['install', '--ignore-scripts']\n",
  )
  assertRuleTriggers(
    'no-unsafe-href-javascript-uri',
    'src/a.mts',
    "link.href = 'javascript:void(0)'\n",
    "link.href = 'https://example.com'\n",
  )
  assertRuleTriggers(
    'no-postmessage-wildcard-origin',
    'src/a.mts',
    "target.postMessage(payload, '*')\n",
    'target.postMessage(payload, trustedOrigin)\n',
  )
  assertRuleTriggers(
    'no-document-cookie-direct-write',
    'src/a.mts',
    "document.cookie = 'session=1'\n",
    'const cookies = parseCookieHeader(header)\n',
  )
  assertRuleTriggers(
    'no-xmlhttprequest-sync',
    'src/a.mts',
    "xhr.open('GET', url, false)\n",
    'const res = await fetch(url)\n',
  )
  assertRuleTriggers(
    'no-window-open-popup',
    'src/a.mts',
    'window.open(url)\n',
    'const parsed = new URL(url)\n',
  )
  assertRuleTriggers(
    'no-hardcoded-jwt-bearer-token',
    'src/a.mts',
    "const auth = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig'\n",
    'const auth = `Bearer ${token}`\n',
  )
  assertRuleTriggers(
    'no-hardcoded-private-key-pem',
    'src/a.mts',
    "const pem = '-----BEGIN RSA PRIVATE KEY-----'\n",
    'const pem = readFileSync(keyPath, "utf8")\n',
  )
})

test('Pass 14 (Loops 261–280) V8 perf & allocation-free rules trigger accurately', () => {
  assertRuleTriggers(
    'no-array-concat-empty-arg',
    'src/a.mts',
    'const copy = items.concat([])\n',
    'const copy = [...items]\n',
  )
  assertRuleTriggers(
    'no-array-slice-negative-zero',
    'src/a.mts',
    'const copy = items.slice(-0)\n',
    'const copy = [...items]\n',
  )
  assertRuleTriggers(
    'no-inplace-copywithin',
    'src/a.mts',
    'items.copyWithin(0, 1)\n',
    'const next = [...items.slice(1), items[0]]\n',
  )
  assertRuleTriggers(
    'no-empty-array-fill',
    'src/a.mts',
    'const arr = [].fill(0)\n',
    'const arr = Array.from({ length: 4 }, () => 0)\n',
  )
  assertRuleTriggers(
    'no-empty-array-transform',
    'src/a.mts',
    'const arr = [].toReversed()\n',
    'const arr = items.toReversed()\n',
  )
  assertRuleTriggers(
    'no-string-trim-twice',
    'src/a.mts',
    'const clean = raw.trim().trimStart()\n',
    'const clean = raw.trim()\n',
  )
  assertRuleTriggers(
    'no-string-replace-self-noop',
    'src/a.mts',
    "const out = raw.replaceAll('a', 'a')\n",
    "const out = raw.replaceAll('a', 'b')\n",
  )
  assertRuleTriggers(
    'no-string-slice-zero-length',
    'src/a.mts',
    'const copy = text.slice(0, text.length)\n',
    'const head = text.slice(0, limit)\n',
  )
  assertRuleTriggers(
    'no-string-prefix-slice-eq',
    'src/a.mts',
    "if (name.slice(0, 5) === 'vowen') { run() }\n",
    "if (name.startsWith('vowen')) { run() }\n",
  )
  assertRuleTriggers(
    'no-string-suffix-slice-eq',
    'src/a.mts',
    "if (file.slice(-4) === '.mts') { run() }\n",
    "if (file.endsWith('.mts')) { run() }\n",
  )
  assertRuleTriggers(
    'no-string-literal-concat-method',
    'src/a.mts',
    "const full = 'vowen-'.concat(name)\n",
    'const full = `vowen-${name}`\n',
  )
  assertRuleTriggers(
    'no-object-assign-empty-empty',
    'src/a.mts',
    'const empty = Object.assign({}, {})\n',
    'const empty = {}\n',
  )
  assertRuleTriggers(
    'no-object-keys-negative-length',
    'src/a.mts',
    'if (Object.keys(obj).length < 0) { run() }\n',
    'if (Object.keys(obj).length === 0) { run() }\n',
  )
  assertRuleTriggers(
    'no-collection-negative-size',
    'src/a.mts',
    'if (seen.size < 0) { run() }\n',
    'if (seen.size === 0) { run() }\n',
  )
  assertRuleTriggers(
    'no-new-set-redundant-spread',
    'src/a.mts',
    'const s = new Set([...items])\n',
    'const s = new Set(items)\n',
  )
  assertRuleTriggers(
    'no-exponent-zero-or-one-literal',
    'src/a.mts',
    'const v = base ** 1\n',
    'const v = base ** 2\n',
  )
  assertRuleTriggers(
    'no-math-round-double-call',
    'src/a.mts',
    'const n = Math.floor(Math.round(val))\n',
    'const n = Math.round(val)\n',
  )
  assertRuleTriggers(
    'no-math-abs-double-call',
    'src/a.mts',
    'const n = Math.abs(Math.abs(delta))\n',
    'const n = Math.abs(delta)\n',
  )
  assertRuleTriggers(
    'no-math-min-max-same-arg',
    'src/a.mts',
    'const n = Math.max(count, count)\n',
    'const n = Math.max(count, limit)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-function-or-symbol',
    'src/a.mts',
    'const s = JSON.stringify(() => 1)\n',
    'const s = JSON.stringify({ ok: true })\n',
  )
})

test('Pass 15 & 16 (Loops 281–320) TypeScript, Async/Error, ESM & Tooling rules trigger accurately', () => {
  // Pass 15 (281–300)
  assertRuleTriggers(
    'no-ts-expect-error-without-reason',
    'src/a.mts',
    '// @ts-expect-error\nconst x = 1\n',
    '// @ts-expect-error narrowing synthetic fixture\nconst x = 1\n',
  )
  assertRuleTriggers(
    'no-ts-unnecessary-type-constraint',
    'src/a.mts',
    'function id<T extends unknown>(x: T): T { return x }\n',
    'function id<T>(x: T): T { return x }\n',
  )
  assertRuleTriggers(
    'no-ts-non-null-after-optional-call',
    'src/a.mts',
    'const out = fn?.()!\n',
    'const out = fn?.()\n',
  )
  assertRuleTriggers(
    'no-ts-double-non-null-assert',
    'src/a.mts',
    'const out = value!!;\n',
    'const out = value;\n',
  )
  assertRuleTriggers(
    'no-ts-as-same-primitive',
    'src/a.mts',
    "const s = 'hello' as string\nconst n = 42 as number\n",
    "const s = 'hello'\nconst n = 42\n",
  )
  assertRuleTriggers(
    'no-ts-redundant-type-union-dup',
    'src/a.mts',
    'type Name = string | string\n',
    'type Name = string | null\n',
  )
  assertRuleTriggers(
    'no-ts-never-intersection',
    'src/a.mts',
    'type Bad = string & never\n',
    'type Good = string & { readonly brand: true }\n',
  )
  assertRuleTriggers(
    'no-ts-unknown-union-absorb',
    'src/a.mts',
    'type AnyVal = string | unknown\n',
    'type AnyVal = unknown\n',
  )
  assertRuleTriggers(
    'no-ts-duplicate-readonly-modifier',
    'src/a.mts',
    'type List = readonly readonly string[]\n',
    'type List = readonly string[]\n',
  )
  assertRuleTriggers(
    'no-ts-enum-declaration',
    'src/a.mts',
    'export enum Color { Red = 1 }\n',
    'export const Color = { Red: 1 } as const\n',
  )
  assertRuleTriggers(
    'no-ts-parameter-property',
    'src/a.mts',
    'class Box { constructor(public readonly id: string) {} }\n',
    'class Box { readonly id: string; constructor(id: string) { this.id = id } }\n',
  )
  assertRuleTriggers(
    'no-ts-import-equals-require',
    'src/a.mts',
    "import fs = require('node:fs')\n",
    "import fs from 'node:fs'\n",
  )
  assertRuleTriggers(
    'no-ts-export-equals',
    'src/a.mts',
    'export = handler\n',
    'export default handler\n',
  )
  assertRuleTriggers(
    'no-typeof-equality-non-string',
    'src/a.mts',
    'if (typeof x === undefined) { run() }\n',
    "if (typeof x === 'undefined') { run() }\n",
  )
  assertRuleTriggers(
    'no-compare-typeof-to-typeof-self',
    'src/a.mts',
    'const same = typeof x === typeof x\n',
    'const same = typeof x === typeof y\n',
  )
  assertRuleTriggers(
    'no-null-ordered-compare',
    'src/a.mts',
    'if (count >= null) { run() }\n',
    'if (count !== null && count >= 0) { run() }\n',
  )
  assertRuleTriggers(
    'no-boolean-arithmetic',
    'src/a.mts',
    'const n = true + 1\n',
    'const n = Number(flag) + 1\n',
  )
  assertRuleTriggers(
    'no-nan-arithmetic-literal',
    'src/a.mts',
    'const n = NaN + 1\n',
    'const n = Number.NaN\n',
  )
  assertRuleTriggers(
    'no-infinity-indeterminate-math',
    'src/a.mts',
    'const n = Infinity / Infinity\n',
    'const n = Number.POSITIVE_INFINITY\n',
  )
  assertRuleTriggers(
    'no-ternary-identical-literal-branches',
    'src/a.mts',
    "const label = ok ? 'same' : 'same'\n",
    "const label = ok ? 'yes' : 'no'\n",
  )

  // Pass 16 (301–320)
  assertRuleTriggers(
    'no-await-non-async-literal',
    'src/a.mts',
    'const n = await 42\n',
    'const n = 42\n',
  )
  assertRuleTriggers(
    'no-double-await',
    'src/a.mts',
    'const res = await await load()\n',
    'const res = await load()\n',
  )
  assertRuleTriggers(
    'no-promise-allsettled-single',
    'src/a.mts',
    'const out = await Promise.allSettled([task])\n',
    'const out = await Promise.allSettled([taskA, taskB])\n',
  )
  assertRuleTriggers(
    'no-promise-resolve-empty-then',
    'src/a.mts',
    'Promise.resolve().then(flush)\n',
    'queueMicrotask(flush)\n',
  )
  assertRuleTriggers(
    'no-new-promise-noop-executor',
    'src/a.mts',
    'const hang = new Promise(() => {})\n',
    'const done = new Promise(resolve => { resolve(1) })\n',
  )
  assertRuleTriggers(
    'no-throw-void-expression',
    'src/a.mts',
    'throw void fail()\n',
    "throw new Error('failed')\n",
  )
  assertRuleTriggers(
    'no-throw-plain-object-literal',
    'src/a.mts',
    "throw { code: 'ERR' }\n",
    "throw new Error('ERR')\n",
  )
  assertRuleTriggers(
    'no-catch-binding-reassign',
    'src/a.mts',
    "try { run() } catch (err) { err = new Error('masked') }\n",
    "try { run() } catch (err) { throw new Error('wrapped', { cause: err }) }\n",
  )
  assertRuleTriggers(
    'no-boolean-return-if-else',
    'src/a.mts',
    'if (ok) { return true } else { return false }\n',
    'return Boolean(ok)\n',
  )
  assertRuleTriggers(
    'no-import-self-dot',
    'src/a.mts',
    "import { x } from '.'\n",
    "import { x } from './leaf.mts'\n",
  )
  assertRuleTriggers(
    'no-import-node-modules-path',
    'src/a.mts',
    "import pkg from '../node_modules/pkg/index.mjs'\n",
    "import pkg from 'pkg'\n",
  )
  assertRuleTriggers(
    'no-empty-export-braces',
    'src/a.mts',
    'export {}\n',
    'export const ok = true\n',
  )
  assertRuleTriggers(
    'no-cjs-module-exports-in-mts',
    'src/a.mts',
    'module.exports = { ok: true }\n',
    'export const ok = true\n',
  )
  assertRuleTriggers(
    'no-console-group-calls',
    'src/a.mts',
    "console.group('section')\n",
    "process.stdout.write('section\\n')\n",
  )
  assertRuleTriggers(
    'no-console-count-call',
    'src/a.mts',
    "console.count('hit')\n",
    'hits += 1\n',
  )
  assertRuleTriggers(
    'no-global-alert-prompt',
    'src/a.mts',
    "alert('hi')\n",
    "process.stdout.write('hi\\n')\n",
  )
  assertRuleTriggers(
    'no-nocommit-comment-marker',
    'src/a.mts',
    '// NOCOMMIT temporary debug\nconst x = 1\n',
    '// Intentional fast-path guard.\nconst x = 1\n',
  )
  assertRuleTriggers(
    'no-foreign-linter-directive',
    'src/a.mts',
    '// biome-ignore lint/suspicious: legacy\nconst x = 1\n',
    '// oxlint-disable-next-line eslint/complexity -- state machine\nconst x = 1\n',
  )
  assertRuleTriggers(
    'no-prettier-ignore-directive',
    'src/a.mts',
    '// prettier-ignore\nconst m = [1, 2]\n',
    'const m = [1, 2]\n',
  )
  assertRuleTriggers(
    'no-empty-loop-semicolon',
    'src/a.mts',
    'while (pending);\n',
    'while (pending) { step() }\n',
  )
})
