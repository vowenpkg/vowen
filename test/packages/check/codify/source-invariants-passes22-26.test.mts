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

test('Pass 22 (Loops 421–440) Node 26 Fetch/Headers/Response/Streams/Events/FS/Process rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-headers-empty-name',
    'src/a.mts',
    "const v = req.headers.get('')\n",
    "const v = req.headers.get('content-type')\n",
  )
  assertRuleTriggers(
    'no-new-response-invalid-status',
    'src/a.mts',
    "const res = new Response('ok', { status: 0 })\n",
    "const res = new Response('ok', { status: 200 })\n",
  )
  assertRuleTriggers(
    'no-fetch-get-with-body',
    'src/a.mts',
    "await fetch(url, { method: 'GET', body: payload })\n",
    "await fetch(url, { method: 'POST', body: payload })\n",
  )
  assertRuleTriggers(
    'no-url-protocol-missing-colon',
    'src/a.mts',
    "if (url.protocol === 'https') {}\n",
    "if (url.protocol === 'https:') {}\n",
  )
  assertRuleTriggers(
    'no-blob-empty-array-only',
    'src/a.mts',
    'const b = new Blob([])\n',
    'const b = new Blob()\n',
  )
  assertRuleTriggers(
    'no-compression-stream-invalid-format',
    'src/a.mts',
    "const cs = new CompressionStream('lz4')\n",
    "const cs = new CompressionStream('gzip')\n",
  )
  assertRuleTriggers(
    'no-readable-stream-empty-source',
    'src/a.mts',
    'const rs = new ReadableStream({})\n',
    'const rs = new ReadableStream()\n',
  )
  assertRuleTriggers(
    'no-writable-stream-empty-sink',
    'src/a.mts',
    'const ws = new WritableStream({})\n',
    'const ws = new WritableStream()\n',
  )
  assertRuleTriggers(
    'no-event-target-empty-type',
    'src/a.mts',
    "target.addEventListener('', onEvent)\n",
    "target.addEventListener('change', onEvent)\n",
  )
  assertRuleTriggers(
    'no-new-custom-event-empty-type',
    'src/a.mts',
    "const ev = new CustomEvent('')\n",
    "const ev = new CustomEvent('ready')\n",
  )
  assertRuleTriggers(
    'no-broadcast-channel-empty-name',
    'src/a.mts',
    "const ch = new BroadcastChannel('')\n",
    "const ch = new BroadcastChannel('vowen-sync')\n",
  )
  assertRuleTriggers(
    'no-message-channel-unused-ctor',
    'src/a.mts',
    'new MessageChannel()\n',
    'const { port1, port2 } = new MessageChannel()\n',
  )
  assertRuleTriggers(
    'no-diagnostics-channel-empty-name',
    'src/a.mts',
    "const ch = diagnostics_channel.channel('')\n",
    "const ch = diagnostics_channel.channel('vowen:scan')\n",
  )
  assertRuleTriggers(
    'no-fs-symlink-invalid-type',
    'src/a.mts',
    "symlinkSync(src, dst, 'link')\n",
    "symlinkSync(src, dst, 'file')\n",
  )
  assertRuleTriggers(
    'no-fs-copyfile-self-ident',
    'src/a.mts',
    'copyFileSync(target, target)\n',
    'copyFileSync(src, dst)\n',
  )
  assertRuleTriggers(
    'no-fs-rename-self-ident',
    'src/a.mts',
    'renameSync(target, target)\n',
    'renameSync(src, dst)\n',
  )
  assertRuleTriggers(
    'no-fs-rm-root-slash-literal',
    'src/a.mts',
    "rmSync('/', { recursive: true })\n",
    'rmSync(tmpDir, { recursive: true })\n',
  )
  assertRuleTriggers(
    'no-fs-truncate-negative-len',
    'src/a.mts',
    'truncateSync(file, -1)\n',
    'truncateSync(file, 0)\n',
  )
  assertRuleTriggers(
    'no-child-process-negative-timeout',
    'src/a.mts',
    "spawnSync('git', ['status'], { timeout: -10 })\n",
    "spawnSync('git', ['status'], { timeout: 5000 })\n",
  )
  assertRuleTriggers(
    'no-child-process-zero-maxbuffer',
    'src/a.mts',
    "execFileSync('git', ['status'], { maxBuffer: 0 })\n",
    "execFileSync('git', ['status'], { maxBuffer: 1024 * 1024 })\n",
  )
})

test('Pass 23 (Loops 441–460) API key/DSN secrets, crypto hygiene, CSP/cookie/DOM XSS & SSH/Docker rules trigger accurately', () => {
  const fakeOpenAi = `${'sk-'}${'proj-'}${'A'.repeat(24)}`
  const fakeAnthropic = `${'sk-'}${'ant-'}${'B'.repeat(24)}`
  const fakeGoogle = `${'AI'}${'za'}${'C'.repeat(32)}`
  const fakeGitlab = `${'gl'}${'pat-'}${'D'.repeat(20)}`
  const fakePypi = `${'py'}${'pi-'}${'E'.repeat(24)}`
  const fakeHf = `${'h'}${'f_'}${'F'.repeat(24)}`
  const fakeBasic = `${'Basic '}${'dXNlcjpwYXNzMTIzNA=='}`

  assertRuleTriggers(
    'no-hardcoded-openai-api-key',
    'src/a.mts',
    `const key = '${fakeOpenAi}'\n`,
    "const key = process.env.OPENAI_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-anthropic-api-key',
    'src/a.mts',
    `const key = '${fakeAnthropic}'\n`,
    "const key = process.env.ANTHROPIC_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-google-api-key',
    'src/a.mts',
    `const key = '${fakeGoogle}'\n`,
    "const key = process.env.GOOGLE_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-gitlab-token',
    'src/a.mts',
    `const tok = '${fakeGitlab}'\n`,
    "const tok = process.env.GITLAB_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-pypi-token',
    'src/a.mts',
    `const tok = '${fakePypi}'\n`,
    "const tok = process.env.PYPI_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-huggingface-token',
    'src/a.mts',
    `const tok = '${fakeHf}'\n`,
    "const tok = process.env.HF_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-basic-auth-header',
    'src/a.mts',
    `const auth = '${fakeBasic}'\n`,
    'const auth = buildAuthHeader(token)\n',
  )
  assertRuleTriggers(
    'no-hardcoded-db-dsn-password',
    'src/a.mts',
    "const dsn = 'postgres://admin:secret@db.internal/app'\n",
    "const dsn = process.env.DATABASE_URL ?? ''\n",
  )
  assertRuleTriggers(
    'no-crypto-weak-hkdf-digest',
    'src/a.mts',
    "const out = hkdfSync('sha1', ikm, salt, info, 32)\n",
    "const out = hkdfSync('sha256', ikm, salt, info, 32)\n",
  )
  assertRuleTriggers(
    'no-crypto-static-salt-literal',
    'src/a.mts',
    "const key = scryptSync(secret, 'salt', 32)\n",
    'const key = scryptSync(secret, randomBytes(16), 32)\n',
  )
  assertRuleTriggers(
    'no-crypto-randomint-equal-bounds',
    'src/a.mts',
    'const n = randomInt(5, 5)\n',
    'const n = randomInt(1, 5)\n',
  )
  assertRuleTriggers(
    'no-crypto-randomint-zero-max',
    'src/a.mts',
    'const n = randomInt(0)\n',
    'const n = randomInt(10)\n',
  )
  assertRuleTriggers(
    'no-tls-secure-protocol-legacy',
    'src/a.mts',
    "const opts = { secureProtocol: 'TLSv1_method' }\n",
    "const opts = { minVersion: 'TLSv1.3' }\n",
  )
  assertRuleTriggers(
    'no-csp-unsafe-eval-directive',
    'src/a.mts',
    "const csp = \"default-src 'self'; script-src 'unsafe-eval'\"\n",
    'const csp = "default-src \'self\'"\n',
  )
  assertRuleTriggers(
    'no-cookie-samesite-none-insecure',
    'src/a.mts',
    "const c = 'sid=1; Path=/; SameSite=None'\n",
    "const c = 'sid=1; Path=/; SameSite=None; Secure'\n",
  )
  assertRuleTriggers(
    'no-dom-insert-adjacent-html',
    'src/a.mts',
    "el.insertAdjacentHTML('beforeend', markup)\n",
    'el.append(node)\n',
  )
  assertRuleTriggers(
    'no-dom-range-contextual-fragment',
    'src/a.mts',
    'const frag = range.createContextualFragment(html)\n',
    'const frag = document.createDocumentFragment()\n',
  )
  assertRuleTriggers(
    'no-location-href-javascript',
    'src/a.mts',
    "location.href = 'javascript:void(0)'\n",
    "location.href = 'https://example.com'\n",
  )
  assertRuleTriggers(
    'no-ssh-strict-host-key-checking-no',
    'src/a.mts',
    "const args = ['-o', 'StrictHostKeyChecking=no', host]\n",
    "const args = ['-o', 'StrictHostKeyChecking=yes', host]\n",
  )
  assertRuleTriggers(
    'no-docker-privileged-flag',
    'src/a.mts',
    "const args = ['run', '--privileged', image]\n",
    "const args = ['run', '--read-only', image]\n",
  )
})

test('Pass 24 (Loops 461–480) V8 perf, empty-literal folding, Number range, Math & Date rules trigger accurately', () => {
  assertRuleTriggers(
    'no-array-join-empty-literal',
    'src/a.mts',
    "const s = [].join(',')\n",
    "const s = items.join(',')\n",
  )
  assertRuleTriggers(
    'no-array-includes-empty-literal',
    'src/a.mts',
    'const has = [].includes(target)\n',
    'const has = items.includes(target)\n',
  )
  assertRuleTriggers(
    'no-array-indexof-empty-literal',
    'src/a.mts',
    'const idx = [].indexOf(target)\n',
    'const idx = items.indexOf(target)\n',
  )
  assertRuleTriggers(
    'no-array-at-empty-literal',
    'src/a.mts',
    'const first = [].at(0)\n',
    'const first = items[0]\n',
  )
  assertRuleTriggers(
    'no-object-assign-same-target-source',
    'src/a.mts',
    'Object.assign(cfg, cfg)\n',
    'Object.assign(dst, src)\n',
  )
  assertRuleTriggers(
    'no-object-is-same-ident',
    'src/a.mts',
    'const same = Object.is(val, val)\n',
    'const same = Object.is(left, right)\n',
  )
  assertRuleTriggers(
    'no-object-getownpropertynames-empty',
    'src/a.mts',
    'const names = Object.getOwnPropertyNames({})\n',
    'const names = Object.getOwnPropertyNames(obj)\n',
  )
  assertRuleTriggers(
    'no-map-lookup-after-empty-ctor',
    'src/a.mts',
    'const v = new Map().get(key)\n',
    'const v = cache.get(key)\n',
  )
  assertRuleTriggers(
    'no-set-lookup-after-empty-ctor',
    'src/a.mts',
    'const ok = new Set().has(key)\n',
    'const ok = seen.has(key)\n',
  )
  assertRuleTriggers(
    'no-string-case-trim-on-empty-literal',
    'src/a.mts',
    "const s = ''.toLowerCase()\n",
    'const s = text.toLowerCase()\n',
  )
  assertRuleTriggers(
    'no-string-slice-empty-literal',
    'src/a.mts',
    "const s = ''.slice(0, 4)\n",
    'const s = text.slice(0, 4)\n',
  )
  assertRuleTriggers(
    'no-string-split-empty-literal-receiver',
    'src/a.mts',
    "const parts = ''.split(',')\n",
    "const parts = text.split(',')\n",
  )
  assertRuleTriggers(
    'no-number-tofixed-gt-100',
    'src/a.mts',
    'const s = num.toFixed(150)\n',
    'const s = num.toFixed(2)\n',
  )
  assertRuleTriggers(
    'no-number-toprecision-zero',
    'src/a.mts',
    'const s = num.toPrecision(0)\n',
    'const s = num.toPrecision(4)\n',
  )
  assertRuleTriggers(
    'no-number-toexponential-negative',
    'src/a.mts',
    'const s = num.toExponential(-2)\n',
    'const s = num.toExponential(2)\n',
  )
  assertRuleTriggers(
    'no-math-hypot-single-arg',
    'src/a.mts',
    'const d = Math.hypot(dx)\n',
    'const d = Math.hypot(dx, dy)\n',
  )
  assertRuleTriggers(
    'no-math-clz32-zero-literal',
    'src/a.mts',
    'const bits = Math.clz32(0)\n',
    'const bits = Math.clz32(mask)\n',
  )
  assertRuleTriggers(
    'no-math-fround-double-call',
    'src/a.mts',
    'const f = Math.fround(Math.fround(x))\n',
    'const f = Math.fround(x)\n',
  )
  assertRuleTriggers(
    'no-math-trig-exp-zero-literal',
    'src/a.mts',
    'const v = Math.exp(0)\n',
    'const v = Math.exp(x)\n',
  )
  assertRuleTriggers(
    'no-date-parse-empty-string',
    'src/a.mts',
    "const ts = Date.parse('')\n",
    "const ts = Date.parse('2026-01-01T00:00:00Z')\n",
  )
})

test('Pass 25 (Loops 481–500) TypeScript utility/primitive/never precision & operator identity rules trigger accurately', () => {
  assertRuleTriggers(
    'no-ts-awaited-of-awaited',
    'src/a.mts',
    'type T = Awaited<Awaited<Promise<string>>>\n',
    'type T = Awaited<Promise<string>>\n',
  )
  assertRuleTriggers(
    'no-ts-uppercase-of-uppercase',
    'src/a.mts',
    'type U = Uppercase<Uppercase<Name>>\n',
    'type U = Uppercase<Name>\n',
  )
  assertRuleTriggers(
    'no-ts-lowercase-of-lowercase',
    'src/a.mts',
    'type L = Lowercase<Lowercase<Name>>\n',
    'type L = Lowercase<Name>\n',
  )
  assertRuleTriggers(
    'no-ts-readonlyarray-of-never',
    'src/a.mts',
    'type Empty = ReadonlyArray<never>\n',
    'type Empty = readonly []\n',
  )
  assertRuleTriggers(
    'no-ts-return-type-never-arg',
    'src/a.mts',
    'type R = ReturnType<never>\n',
    'type R = ReturnType<typeof run>\n',
  )
  assertRuleTriggers(
    'no-ts-parameters-never-arg',
    'src/a.mts',
    'type P = Parameters<never>\n',
    'type P = Parameters<typeof run>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-primitive-alias',
    'src/a.mts',
    'type S = Readonly<string>\n',
    'type S = Readonly<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-partial-primitive-alias',
    'src/a.mts',
    'type N = Partial<number>\n',
    'type N = Partial<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-required-primitive-alias',
    'src/a.mts',
    'type B = Required<boolean>\n',
    'type B = Required<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-nonnullable-null-only',
    'src/a.mts',
    'type X = NonNullable<null>\n',
    'type X = NonNullable<string | null>\n',
  )
  assertRuleTriggers(
    'no-ts-any-intersection',
    'src/a.mts',
    'type Bad = Config & any\n',
    'type Good = Config & Extra\n',
  )
  assertRuleTriggers(
    'no-ts-unknown-intersection',
    'src/a.mts',
    'type Redundant = Config & unknown\n',
    'type Clean = Config\n',
  )
  assertRuleTriggers(
    'no-ts-never-union-redundant',
    'src/a.mts',
    'type T = string | never\n',
    'type T = string | number\n',
  )
  assertRuleTriggers(
    'no-ts-asserts-any',
    'src/a.mts',
    'function check(v: unknown): asserts v is any {}\n',
    'function check(v: unknown): asserts v is string {}\n',
  )
  assertRuleTriggers(
    'no-bitwise-or-and-same-ident',
    'src/a.mts',
    'const m = flags | flags\n',
    'const m = flags | extra\n',
  )
  assertRuleTriggers(
    'no-bitwise-xor-same-ident',
    'src/a.mts',
    'const z = bits ^ bits\n',
    'const z = bits ^ mask\n',
  )
  assertRuleTriggers(
    'no-subtract-same-ident',
    'src/a.mts',
    'const d = count - count\n',
    'const d = end - start\n',
  )
  assertRuleTriggers(
    'no-divide-same-ident',
    'src/a.mts',
    'const r = total / total\n',
    'const r = part / total\n',
  )
  assertRuleTriggers(
    'no-multiply-by-zero-literal',
    'src/a.mts',
    'const z = count * 0\n',
    'const z = count * 2\n',
  )
  assertRuleTriggers(
    'no-add-subtract-zero-literal',
    'src/a.mts',
    'const n = offset + 0\n',
    'const n = offset + 1\n',
  )
})

test('Pass 26 (Loops 501–520) Async/Error/JSON/ESM/Test/Tooling/V8-native & empty-loop rules trigger accurately', () => {
  assertRuleTriggers(
    'no-async-generator-empty-body',
    'src/a.mts',
    'async function* streamItems() {}\n',
    'async function* streamItems() { yield 1 }\n',
  )
  assertRuleTriggers(
    'no-promise-all-map-empty-array',
    'src/a.mts',
    'const res = await Promise.all([].map(fn))\n',
    'const res = await Promise.all(items.map(fn))\n',
  )
  assertRuleTriggers(
    'no-promise-reject-promise-resolve',
    'src/a.mts',
    'const p = Promise.reject(Promise.resolve(1))\n',
    "const p = Promise.reject(new Error('failed'))\n",
  )
  assertRuleTriggers(
    'no-new-error-undefined-message',
    'src/a.mts',
    'throw new Error(undefined)\n',
    "throw new Error('missing input')\n",
  )
  assertRuleTriggers(
    'no-throw-symbol-call',
    'src/a.mts',
    "throw Symbol('abort')\n",
    "throw new Error('abort')\n",
  )
  assertRuleTriggers(
    'no-throw-arrow-function',
    'src/a.mts',
    'throw () => 1\n',
    "throw new Error('boom')\n",
  )
  assertRuleTriggers(
    'no-empty-constructor-body',
    'src/a.mts',
    'class Box { constructor() {} }\n',
    'class Box { constructor(readonly id: string) {} }\n',
  )
  assertRuleTriggers(
    'no-json-parse-empty-string',
    'src/a.mts',
    "const data = JSON.parse('')\n",
    'const data = JSON.parse(raw)\n',
  )
  assertRuleTriggers(
    'no-json-parse-undefined-arg',
    'src/a.mts',
    'const data = JSON.parse(undefined)\n',
    'const data = JSON.parse(raw)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-empty-replacer-array',
    'src/a.mts',
    'const txt = JSON.stringify(payload, [])\n',
    'const txt = JSON.stringify(payload, null, 2)\n',
  )
  assertRuleTriggers(
    'no-import-empty-specifier',
    'src/a.mts',
    "import { foo } from ''\n",
    "import { foo } from './foo.mts'\n",
  )
  assertRuleTriggers(
    'no-dynamic-import-empty-string',
    'src/a.mts',
    "const mod = await import('')\n",
    "const mod = await import('./mod.mts')\n",
  )
  assertRuleTriggers(
    'no-export-star-from-self-dot',
    'src/a.mts',
    "export * from '.'\n",
    "export { run } from './run.mts'\n",
  )
  assertRuleTriggers(
    'no-test-only-in-source',
    'src/a.mts',
    "test.only('focus', () => {})\n",
    "test('normal', () => {})\n",
  )
  assertRuleTriggers(
    'no-test-skip-in-source',
    'src/a.mts',
    "describe.skip('suite', () => {})\n",
    "describe('suite', () => {})\n",
  )
  assertRuleTriggers(
    'no-console-warn-error-empty-call',
    'src/a.mts',
    'console.error()\n',
    "console.error('failed')\n",
  )
  assertRuleTriggers(
    'no-oxlint-disable-without-rule',
    'src/a.mts',
    '// oxlint-disable-next-line\nconst x = 1\n',
    '// oxlint-disable-next-line eslint/complexity -- bounded parser\nconst x = 1\n',
  )
  assertRuleTriggers(
    'no-v8-native-syntax-percent',
    'src/a.mts',
    '%OptimizeFunctionOnNextCall(run)\n',
    'run()\n',
  )
  assertRuleTriggers(
    'no-empty-while-block',
    'src/a.mts',
    'while (waiting) {}\n',
    'while (waiting) { step() }\n',
  )
  assertRuleTriggers(
    'no-empty-do-while-loop',
    'src/a.mts',
    'do {} while (waiting)\n',
    'do { step() } while (waiting)\n',
  )
})
