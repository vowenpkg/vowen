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

test('Pass 32 (Loops 621–640) Node 26 URL/Response/File/Buffer/FS/DNS/Net/ESM rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-url-canparse-empty-string',
    'src/a.mts',
    "const ok = URL.canParse('')\n",
    'const ok = URL.canParse(raw)\n',
  )
  assertRuleTriggers(
    'no-url-pattern-empty-string',
    'src/a.mts',
    "const pat = new URLPattern('')\n",
    "const pat = new URLPattern({ pathname: '/api/:id' })\n",
  )
  assertRuleTriggers(
    'no-response-redirect-empty-url',
    'src/a.mts',
    "const res = Response.redirect('')\n",
    "const res = Response.redirect('https://example.com')\n",
  )
  assertRuleTriggers(
    'no-response-json-undefined-arg',
    'src/a.mts',
    'const res = Response.json(undefined)\n',
    'const res = Response.json({ ok: true })\n',
  )
  assertRuleTriggers(
    'no-new-file-empty-name',
    'src/a.mts',
    "const f = new File(['data'], '')\n",
    "const f = new File(['data'], 'report.txt')\n",
  )
  assertRuleTriggers(
    'no-new-message-event-empty-type',
    'src/a.mts',
    "const ev = new MessageEvent('')\n",
    "const ev = new MessageEvent('message', { data: 1 })\n",
  )
  assertRuleTriggers(
    'no-buffer-from-empty-array',
    'src/a.mts',
    'const b = Buffer.from([])\n',
    'const b = Buffer.alloc(0)\n',
  )
  assertRuleTriggers(
    'no-buffer-bytelength-empty-string',
    'src/a.mts',
    "const n = Buffer.byteLength('')\n",
    'const n = Buffer.byteLength(payload)\n',
  )
  assertRuleTriggers(
    'no-buffer-isencoding-empty-string',
    'src/a.mts',
    "const ok = Buffer.isEncoding('')\n",
    'const ok = Buffer.isEncoding(enc)\n',
  )
  assertRuleTriggers(
    'no-fs-access-empty-path',
    'src/a.mts',
    "accessSync('')\n",
    'accessSync(target)\n',
  )
  assertRuleTriggers(
    'no-fs-realpath-empty-path',
    'src/a.mts',
    "const p = realpathSync('')\n",
    'const p = realpathSync(target)\n',
  )
  assertRuleTriggers(
    'no-fs-readlink-empty-path',
    'src/a.mts',
    "const p = readlinkSync('')\n",
    'const p = readlinkSync(target)\n',
  )
  assertRuleTriggers(
    'no-fs-mkdir-empty-path',
    'src/a.mts',
    "mkdirSync('')\n",
    'mkdirSync(dir, { recursive: true })\n',
  )
  assertRuleTriggers(
    'no-fs-rm-empty-path',
    'src/a.mts',
    "rmSync('')\n",
    'rmSync(tmpDir, { recursive: true })\n',
  )
  assertRuleTriggers(
    'no-fs-chmod-empty-path',
    'src/a.mts',
    "chmodSync('', 0o600)\n",
    'chmodSync(target, 0o600)\n',
  )
  assertRuleTriggers(
    'no-fs-readfile-empty-path',
    'src/a.mts',
    "const raw = readFileSync('', 'utf8')\n",
    "const raw = readFileSync(target, 'utf8')\n",
  )
  assertRuleTriggers(
    'no-fs-writefile-empty-path',
    'src/a.mts',
    "writeFileSync('', 'ok')\n",
    "writeFileSync(target, 'ok')\n",
  )
  assertRuleTriggers(
    'no-dns-lookup-empty-host',
    'src/a.mts',
    "dns.lookup('', onResult)\n",
    'dns.lookup(host, onResult)\n',
  )
  assertRuleTriggers(
    'no-net-isip-empty-string',
    'src/a.mts',
    "const ver = net.isIP('')\n",
    'const ver = net.isIP(addr)\n',
  )
  assertRuleTriggers(
    'no-import-meta-resolve-empty',
    'src/a.mts',
    "const resolved = import.meta.resolve('')\n",
    "const resolved = import.meta.resolve('./mod.mts')\n",
  )
})

test('Pass 33 (Loops 641–660) Secret bans, WebCrypto SHA-1, security headers & 0o666 rules trigger accurately', () => {
  const fakeWhsec = `${'whsec'}_${'A'.repeat(32)}`
  const fakeShop = `${'shp'}${'at_'}${'a'.repeat(32)}`
  const fakeDocker = `${'dckr'}_${'pat_'}${'A'.repeat(28)}`
  const fakeVault = `${'hvs'}.${'A'.repeat(24)}`
  const fakePscale = `${'pscale'}_${'tkn_'}${'A'.repeat(28)}`
  const fakeSentry = `${'sntrys'}_${'A'.repeat(28)}`
  const fakeGrafana = `${'glsa'}_${'A'.repeat(28)}`
  const fakePosthog = `${'phx'}_${'A'.repeat(28)}`
  const fakeResend = `${'re'}_${'A'.repeat(28)}`
  const fakeRuby = `${'rubygems'}_${'a'.repeat(48)}`
  const fakeGoog = `${'ya29'}.${'A'.repeat(36)}`
  const fakeSlackApp = `${'xapp'}-1-A0123456789-1234567890-${'a'.repeat(32)}`
  const fakeAge = `${'AGE-'}${'SECRET-KEY-1'}${'A'.repeat(58)}`
  const fakeCf = `${'cfut'}_${'A'.repeat(32)}`
  const fakePulumi = `${'pul'}-${'a'.repeat(40)}`

  assertRuleTriggers(
    'no-hardcoded-stripe-webhook-secret',
    'src/a.mts',
    `const secret = '${fakeWhsec}'\n`,
    "const secret = process.env.STRIPE_WEBHOOK_SECRET ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-shopify-access-token',
    'src/a.mts',
    `const tok = '${fakeShop}'\n`,
    "const tok = process.env.SHOPIFY_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-docker-pat',
    'src/a.mts',
    `const tok = '${fakeDocker}'\n`,
    "const tok = process.env.DOCKER_PAT ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-vault-service-token',
    'src/a.mts',
    `const tok = '${fakeVault}'\n`,
    "const tok = process.env.VAULT_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-planetscale-token',
    'src/a.mts',
    `const tok = '${fakePscale}'\n`,
    "const tok = process.env.PSCALE_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-sentry-auth-token',
    'src/a.mts',
    `const tok = '${fakeSentry}'\n`,
    "const tok = process.env.SENTRY_AUTH_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-grafana-service-token',
    'src/a.mts',
    `const tok = '${fakeGrafana}'\n`,
    "const tok = process.env.GRAFANA_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-posthog-personal-key',
    'src/a.mts',
    `const key = '${fakePosthog}'\n`,
    "const key = process.env.POSTHOG_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-resend-api-key',
    'src/a.mts',
    `const key = '${fakeResend}'\n`,
    "const key = process.env.RESEND_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-rubygems-api-key',
    'src/a.mts',
    `const key = '${fakeRuby}'\n`,
    "const key = process.env.RUBYGEMS_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-google-oauth-token',
    'src/a.mts',
    `const tok = '${fakeGoog}'\n`,
    "const tok = process.env.GOOGLE_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-slack-app-token',
    'src/a.mts',
    `const tok = '${fakeSlackApp}'\n`,
    "const tok = process.env.SLACK_APP_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-age-secret-key',
    'src/a.mts',
    `const key = '${fakeAge}'\n`,
    "const key = process.env.AGE_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-cloudflare-r2-token',
    'src/a.mts',
    `const tok = '${fakeCf}'\n`,
    "const tok = process.env.CF_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-pulumi-token',
    'src/a.mts',
    `const tok = '${fakePulumi}'\n`,
    "const tok = process.env.PULUMI_ACCESS_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-webcrypto-weak-sha1-digest',
    'src/a.mts',
    "const d = await crypto.subtle.digest('SHA-1', bytes)\n",
    "const d = await crypto.subtle.digest('SHA-256', bytes)\n",
  )
  assertRuleTriggers(
    'no-x-frame-options-allowall',
    'src/a.mts',
    "res.setHeader('X-Frame-Options', 'ALLOWALL')\n",
    "res.setHeader('X-Frame-Options', 'DENY')\n",
  )
  assertRuleTriggers(
    'no-referrer-policy-unsafe-url',
    'src/a.mts',
    "res.setHeader('Referrer-Policy', 'unsafe-url')\n",
    "res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')\n",
  )
  assertRuleTriggers(
    'no-git-credential-plaintext-store',
    'src/a.mts',
    "const cmd = 'git config credential.helper store'\n",
    "const cmd = 'git config credential.helper osxkeychain'\n",
  )
  assertRuleTriggers(
    'no-chmod-world-writable-666',
    'src/a.mts',
    'chmodSync(target, 0o666)\n',
    'chmodSync(target, 0o600)\n',
  )
})

test('Pass 34 (Loops 661–680) V8 perf Array/Set/Map/Object/Math/Number/BigInt/String rules trigger accurately', () => {
  assertRuleTriggers(
    'no-array-of-empty-call',
    'src/a.mts',
    'const items = Array.of()\n',
    'const items = Array.of(1, 2)\n',
  )
  assertRuleTriggers(
    'no-array-from-empty-string',
    'src/a.mts',
    "const chars = Array.from('')\n",
    'const chars = Array.from(text)\n',
  )
  assertRuleTriggers(
    'no-typed-array-of-empty',
    'src/a.mts',
    'const buf = Uint8Array.of()\n',
    'const buf = new Uint8Array(0)\n',
  )
  assertRuleTriggers(
    'no-new-set-size-empty',
    'src/a.mts',
    'const n = new Set().size\n',
    'const n = seen.size\n',
  )
  assertRuleTriggers(
    'no-new-map-size-empty',
    'src/a.mts',
    'const n = new Map().size\n',
    'const n = cache.size\n',
  )
  assertRuleTriggers(
    'no-object-hasown-empty-literal',
    'src/a.mts',
    "const ok = Object.hasOwn({}, 'id')\n",
    "const ok = Object.hasOwn(obj, 'id')\n",
  )
  assertRuleTriggers(
    'no-math-acos-one-literal',
    'src/a.mts',
    'const v = Math.acos(1)\n',
    'const v = Math.acos(x)\n',
  )
  assertRuleTriggers(
    'no-math-acosh-one-literal',
    'src/a.mts',
    'const v = Math.acosh(1)\n',
    'const v = Math.acosh(x)\n',
  )
  assertRuleTriggers(
    'no-math-atan2-zero-one',
    'src/a.mts',
    'const v = Math.atan2(0, 1)\n',
    'const v = Math.atan2(dy, dx)\n',
  )
  assertRuleTriggers(
    'no-math-imul-zero-arg',
    'src/a.mts',
    'const v = Math.imul(x, 0)\n',
    'const v = Math.imul(x, y)\n',
  )
  assertRuleTriggers(
    'no-math-log-one-literal',
    'src/a.mts',
    'const v = Math.log(1)\n',
    'const v = Math.log(x)\n',
  )
  assertRuleTriggers(
    'no-math-asinh-zero-literal',
    'src/a.mts',
    'const v = Math.asinh(0)\n',
    'const v = Math.asinh(x)\n',
  )
  assertRuleTriggers(
    'no-math-atanh-zero-literal',
    'src/a.mts',
    'const v = Math.atanh(0)\n',
    'const v = Math.atanh(x)\n',
  )
  assertRuleTriggers(
    'no-math-acos-asin-out-of-range',
    'src/a.mts',
    'const v = Math.acos(2)\n',
    'const v = Math.acos(0.5)\n',
  )
  assertRuleTriggers(
    'no-math-min-single-arg',
    'src/a.mts',
    'const v = Math.min(val)\n',
    'const v = Math.min(...vals)\n',
  )
  assertRuleTriggers(
    'no-math-max-single-arg',
    'src/a.mts',
    'const v = Math.max(val)\n',
    'const v = Math.max(...vals)\n',
  )
  assertRuleTriggers(
    'no-number-isfinite-literal',
    'src/a.mts',
    'const ok = Number.isFinite(42)\n',
    'const ok = Number.isFinite(val)\n',
  )
  assertRuleTriggers(
    'no-bigint-of-bigint-literal',
    'src/a.mts',
    'const n = BigInt(0n)\n',
    'const n = BigInt(raw)\n',
  )
  assertRuleTriggers(
    'no-string-repeat-empty-receiver',
    'src/a.mts',
    "const s = ''.repeat(4)\n",
    "const s = ' '.repeat(4)\n",
  )
  assertRuleTriggers(
    'no-string-pad-empty-fill',
    'src/a.mts',
    "const s = text.padStart(4, '')\n",
    "const s = text.padStart(4, '0')\n",
  )
})

test('Pass 35 (Loops 681–700) TypeScript never/unknown utilities & bitwise identity rules trigger accurately', () => {
  assertRuleTriggers(
    'no-ts-readonly-never',
    'src/a.mts',
    'type T = Readonly<never>\n',
    'type T = Readonly<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-uppercase-never',
    'src/a.mts',
    'type T = Uppercase<never>\n',
    'type T = Uppercase<Name>\n',
  )
  assertRuleTriggers(
    'no-ts-lowercase-never',
    'src/a.mts',
    'type T = Lowercase<never>\n',
    'type T = Lowercase<Name>\n',
  )
  assertRuleTriggers(
    'no-ts-capitalize-never',
    'src/a.mts',
    'type T = Capitalize<never>\n',
    'type T = Capitalize<Name>\n',
  )
  assertRuleTriggers(
    'no-ts-uncapitalize-never',
    'src/a.mts',
    'type T = Uncapitalize<never>\n',
    'type T = Uncapitalize<Name>\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-never',
    'src/a.mts',
    'type T = Awaited<never>\n',
    'type T = Awaited<Promise<string>>\n',
  )
  assertRuleTriggers(
    'no-ts-pick-never-target',
    'src/a.mts',
    "type T = Pick<never, 'id'>\n",
    "type T = Pick<Config, 'id'>\n",
  )
  assertRuleTriggers(
    'no-ts-omit-never-target',
    'src/a.mts',
    "type T = Omit<never, 'id'>\n",
    "type T = Omit<Config, 'id'>\n",
  )
  assertRuleTriggers(
    'no-ts-extract-never-second',
    'src/a.mts',
    'type T = Extract<Kind, never>\n',
    'type T = Extract<Kind, string>\n',
  )
  assertRuleTriggers(
    'no-ts-exclude-never-second',
    'src/a.mts',
    'type T = Exclude<Kind, never>\n',
    'type T = Exclude<Kind, null>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-of-readonlyarray',
    'src/a.mts',
    'type T = Readonly<ReadonlyArray<string>>\n',
    'type T = ReadonlyArray<string>\n',
  )
  assertRuleTriggers(
    'no-ts-readonlyset-of-never',
    'src/a.mts',
    'type T = ReadonlySet<never>\n',
    'type T = ReadonlySet<string>\n',
  )
  assertRuleTriggers(
    'no-ts-readonlymap-of-never',
    'src/a.mts',
    'type T = ReadonlyMap<never, string>\n',
    'type T = ReadonlyMap<string, number>\n',
  )
  assertRuleTriggers(
    'no-ts-partial-unknown',
    'src/a.mts',
    'type T = Partial<unknown>\n',
    'type T = Partial<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-required-unknown',
    'src/a.mts',
    'type T = Required<unknown>\n',
    'type T = Required<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-unknown',
    'src/a.mts',
    'type T = Readonly<unknown>\n',
    'type T = Readonly<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-record-unknown-key',
    'src/a.mts',
    'type T = Record<unknown, string>\n',
    'type T = Record<string, string>\n',
  )
  assertRuleTriggers(
    'no-bitwise-xor-zero-literal',
    'src/a.mts',
    'const n = mask ^ 0\n',
    'const n = mask ^ 1\n',
  )
  assertRuleTriggers(
    'no-bitwise-and-neg-one-literal',
    'src/a.mts',
    'const n = mask & -1\n',
    'const n = mask & 0xff\n',
  )
  assertRuleTriggers(
    'no-double-bitwise-not-ident',
    'src/a.mts',
    'const n = ~~value\n',
    'const n = Math.trunc(value)\n',
  )
})

test('Pass 36 (Loops 701–720) ES2025 RegExp.escape/Iterator/Set/Error.isError, generator, loop & export rules trigger accurately', () => {
  assertRuleTriggers(
    'no-sync-generator-empty-body',
    'src/a.mts',
    'function* items() {}\n',
    'function* items() { yield 1 }\n',
  )
  assertRuleTriggers(
    'no-promise-resolve-promise-reject',
    'src/a.mts',
    "const p = Promise.resolve(Promise.reject(new Error('x')))\n",
    "const p = Promise.reject(new Error('x'))\n",
  )
  assertRuleTriggers(
    'no-throw-new-non-error-builtin',
    'src/a.mts',
    'throw new Date()\n',
    "throw new Error('expired')\n",
  )
  assertRuleTriggers(
    'no-error-iserror-literal',
    'src/a.mts',
    'const ok = Error.isError(null)\n',
    'const ok = Error.isError(err)\n',
  )
  assertRuleTriggers(
    'no-json-parse-invalid-js-tokens',
    'src/a.mts',
    "const v = JSON.parse('undefined')\n",
    'const v = JSON.parse(raw)\n',
  )
  assertRuleTriggers(
    'no-regexp-escape-empty-string',
    'src/a.mts',
    "const esc = RegExp.escape('')\n",
    'const esc = RegExp.escape(needle)\n',
  )
  assertRuleTriggers(
    'no-console-log-undefined-literal',
    'src/a.mts',
    'console.log(undefined)\n',
    "console.log('ready')\n",
  )
  assertRuleTriggers(
    'no-iterator-from-empty-array',
    'src/a.mts',
    'const it = Iterator.from([])\n',
    'const it = Iterator.from(items)\n',
  )
  assertRuleTriggers(
    'no-set-union-empty-set',
    'src/a.mts',
    'const next = items.union(new Set())\n',
    'const next = items.union(other)\n',
  )
  assertRuleTriggers(
    'no-set-intersection-empty-set',
    'src/a.mts',
    'const common = items.intersection(new Set())\n',
    'const common = items.intersection(other)\n',
  )
  assertRuleTriggers(
    'no-while-true-immediate-break',
    'src/a.mts',
    'while (true) { break }\n',
    'while (running) { step() }\n',
  )
  assertRuleTriggers(
    'no-do-while-immediate-break',
    'src/a.mts',
    'do { break } while (running)\n',
    'do { step() } while (running)\n',
  )
  assertRuleTriggers(
    'no-for-of-empty-string-literal',
    'src/a.mts',
    "for (const ch of '') { run(ch) }\n",
    'for (const ch of text) { run(ch) }\n',
  )
  assertRuleTriggers(
    'no-switch-empty-default-only',
    'src/a.mts',
    'switch (kind) { default: }\n',
    'switch (kind) { default: handle() }\n',
  )
  assertRuleTriggers(
    'no-unused-new-weakmap-statement',
    'src/a.mts',
    'new WeakMap()\n',
    'const wm = new WeakMap<object, number>()\n',
  )
  assertRuleTriggers(
    'no-unused-new-weakset-statement',
    'src/a.mts',
    'new WeakSet()\n',
    'const ws = new WeakSet<object>()\n',
  )
  assertRuleTriggers(
    'no-unused-new-abort-controller-stmt',
    'src/a.mts',
    'new AbortController()\n',
    'const ac = new AbortController()\n',
  )
  assertRuleTriggers(
    'no-set-clear-after-empty-ctor',
    'src/a.mts',
    'new Set().clear()\n',
    'seen.clear()\n',
  )
  assertRuleTriggers(
    'no-map-clear-after-empty-ctor',
    'src/a.mts',
    'new Map().clear()\n',
    'cache.clear()\n',
  )
  assertRuleTriggers(
    'no-export-default-null',
    'src/a.mts',
    'export default null\n',
    'export const ok = true\n',
  )
})
