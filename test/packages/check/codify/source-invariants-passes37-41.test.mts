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

test('Pass 37 (Loops 721–740) Node 26 SQLite/Zlib/FS/Util/Crypto/Buffer/Intl/Atomics rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-sqlite-empty-path',
    'src/a.mts',
    "const db = new DatabaseSync('')\n",
    "const db = new DatabaseSync(':memory:')\n",
  )
  assertRuleTriggers(
    'no-zlib-compress-empty-string',
    'src/a.mts',
    "const out = gzipSync('')\n",
    'const out = gzipSync(payload)\n',
  )
  assertRuleTriggers(
    'no-fs-open-empty-path',
    'src/a.mts',
    "const fd = openSync('', 'r')\n",
    "const fd = openSync(target, 'r')\n",
  )
  assertRuleTriggers(
    'no-fs-cp-empty-path',
    'src/a.mts',
    "cpSync('', dst)\n",
    'cpSync(src, dst)\n',
  )
  assertRuleTriggers(
    'no-fs-link-empty-path',
    'src/a.mts',
    "linkSync('', dst)\n",
    'linkSync(src, dst)\n',
  )
  assertRuleTriggers(
    'no-fs-chown-empty-path',
    'src/a.mts',
    "chownSync('', 0, 0)\n",
    'chownSync(target, uid, gid)\n',
  )
  assertRuleTriggers(
    'no-fs-utimes-empty-path',
    'src/a.mts',
    "utimesSync('', now, now)\n",
    'utimesSync(target, now, now)\n',
  )
  assertRuleTriggers(
    'no-fs-watch-empty-path',
    'src/a.mts',
    "watch('', onChange)\n",
    'watch(dir, onChange)\n',
  )
  assertRuleTriggers(
    'no-fs-copyfile-empty-path',
    'src/a.mts',
    "copyFileSync('', dst)\n",
    'copyFileSync(src, dst)\n',
  )
  assertRuleTriggers(
    'no-fs-rename-empty-path',
    'src/a.mts',
    "renameSync('', dst)\n",
    'renameSync(src, dst)\n',
  )
  assertRuleTriggers(
    'no-fs-truncate-empty-path',
    'src/a.mts',
    "truncateSync('', 0)\n",
    'truncateSync(target, 0)\n',
  )
  assertRuleTriggers(
    'no-process-emit-warning-empty',
    'src/a.mts',
    "process.emitWarning('')\n",
    "process.emitWarning('Deprecated option')\n",
  )
  assertRuleTriggers(
    'no-util-styletext-empty-format',
    'src/a.mts',
    "const s = styleText('', 'hello')\n",
    "const s = styleText('bold', 'hello')\n",
  )
  assertRuleTriggers(
    'no-util-stripvt-empty-string',
    'src/a.mts',
    "const s = stripVTControlCharacters('')\n",
    'const s = stripVTControlCharacters(raw)\n',
  )
  assertRuleTriggers(
    'no-crypto-create-key-empty-string',
    'src/a.mts',
    "const k = createPublicKey('')\n",
    'const k = createPublicKey(pem)\n',
  )
  assertRuleTriggers(
    'no-crypto-secret-key-empty-buf',
    'src/a.mts',
    'const k = createSecretKey(Buffer.alloc(0))\n',
    'const k = createSecretKey(randomBytes(32))\n',
  )
  assertRuleTriggers(
    'no-buffer-from-empty-encoded-string',
    'src/a.mts',
    "const b = Buffer.from('', 'base64')\n",
    'const b = Buffer.alloc(0)\n',
  )
  assertRuleTriggers(
    'no-intl-supported-locales-empty',
    'src/a.mts',
    'const loc = Intl.NumberFormat.supportedLocalesOf([])\n',
    "const loc = Intl.NumberFormat.supportedLocalesOf(['en-US'])\n",
  )
  assertRuleTriggers(
    'no-atomics-wait-negative-timeout',
    'src/a.mts',
    'Atomics.wait(view, 0, 0, -1)\n',
    'Atomics.wait(view, 0, 0, 100)\n',
  )
  assertRuleTriggers(
    'no-new-headers-empty-array',
    'src/a.mts',
    'const h = new Headers([])\n',
    'const h = new Headers()\n',
  )
})

test('Pass 38 (Loops 741–760) AI/cloud secret bans, HSTS/TLS/WebSocket & JWT expiry rules trigger accurately', () => {
  const fakeXai = `${'xai'}-${'A'.repeat(32)}`
  const fakeGroq = `${'gsk'}_${'A'.repeat(32)}`
  const fakeReplicate = `${'r8'}_${'A'.repeat(32)}`
  const fakePplx = `${'pplx'}-${'a'.repeat(40)}`
  const fakeDoppler = `${'dp'}.st.${'A'.repeat(32)}`
  const fakeNotion = `${'ntn'}_${'A'.repeat(36)}`
  const fakeCircle = `${'CCIPAT'}_${'A'.repeat(32)}`
  const fakeGrafanaCloud = `${'glc'}_${'A'.repeat(32)}`
  const fakeSupaPat = `${'sbp'}_${'a'.repeat(40)}`
  const fakeNetlify = `${'nfp'}_${'A'.repeat(36)}`
  const fakeRender = `${'rnd'}_${'A'.repeat(28)}`
  const fakeNeon = `${'napi'}_${'A'.repeat(36)}`
  const fakeSquare = `${'sq0csp'}-${'A'.repeat(32)}`
  const fakeFb = `${'EAA'}${'A'.repeat(48)}`
  const fakeTs = `${'tskey'}-auth-${'A'.repeat(28)}`
  const fakeFigma = `${'figd'}_${'A'.repeat(36)}`

  assertRuleTriggers(
    'no-hardcoded-xai-api-key',
    'src/a.mts',
    `const k = '${fakeXai}'\n`,
    "const k = process.env.XAI_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-groq-api-key',
    'src/a.mts',
    `const k = '${fakeGroq}'\n`,
    "const k = process.env.GROQ_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-replicate-token',
    'src/a.mts',
    `const k = '${fakeReplicate}'\n`,
    "const k = process.env.REPLICATE_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-perplexity-api-key',
    'src/a.mts',
    `const k = '${fakePplx}'\n`,
    "const k = process.env.PPLX_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-doppler-token',
    'src/a.mts',
    `const k = '${fakeDoppler}'\n`,
    "const k = process.env.DOPPLER_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-notion-token',
    'src/a.mts',
    `const k = '${fakeNotion}'\n`,
    "const k = process.env.NOTION_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-circleci-pat',
    'src/a.mts',
    `const k = '${fakeCircle}'\n`,
    "const k = process.env.CIRCLECI_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-grafana-cloud-token',
    'src/a.mts',
    `const k = '${fakeGrafanaCloud}'\n`,
    "const k = process.env.GRAFANA_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-supabase-pat',
    'src/a.mts',
    `const k = '${fakeSupaPat}'\n`,
    "const k = process.env.SUPABASE_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-netlify-token',
    'src/a.mts',
    `const k = '${fakeNetlify}'\n`,
    "const k = process.env.NETLIFY_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-render-api-key',
    'src/a.mts',
    `const k = '${fakeRender}'\n`,
    "const k = process.env.RENDER_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-neon-api-key',
    'src/a.mts',
    `const k = '${fakeNeon}'\n`,
    "const k = process.env.NEON_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-square-secret',
    'src/a.mts',
    `const k = '${fakeSquare}'\n`,
    "const k = process.env.SQUARE_SECRET ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-facebook-access-token',
    'src/a.mts',
    `const k = '${fakeFb}'\n`,
    "const k = process.env.FB_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-tailscale-auth-key',
    'src/a.mts',
    `const k = '${fakeTs}'\n`,
    "const k = process.env.TAILSCALE_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-figma-pat',
    'src/a.mts',
    `const k = '${fakeFigma}'\n`,
    "const k = process.env.FIGMA_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hsts-max-age-zero',
    'src/a.mts',
    "res.setHeader('Strict-Transport-Security', 'max-age=0')\n",
    "res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains')\n",
  )
  assertRuleTriggers(
    'no-tls-reject-unauthorized-zero',
    'src/a.mts',
    'const opts = { rejectUnauthorized: 0 }\n',
    'const opts = { rejectUnauthorized: true }\n',
  )
  assertRuleTriggers(
    'no-plaintext-ws-remote-url',
    'src/a.mts',
    "const ws = new WebSocket('ws://api.example.com/events')\n",
    "const ws = new WebSocket('wss://api.example.com/events')\n",
  )
  assertRuleTriggers(
    'no-jwt-verify-disabled',
    'src/a.mts',
    'jwt.verify(token, pubKey, { ignoreExpiration: true })\n',
    'jwt.verify(token, pubKey)\n',
  )
})

test('Pass 39 (Loops 761–780) V8 perf empty-string/Reflect/Object/Math/TypedArray/coercion rules trigger accurately', () => {
  assertRuleTriggers(
    'no-string-starts-ends-empty-receiver',
    'src/a.mts',
    "const ok = ''.startsWith(prefix)\n",
    'const ok = text.startsWith(prefix)\n',
  )
  assertRuleTriggers(
    'no-string-indexof-empty-receiver',
    'src/a.mts',
    "const idx = ''.indexOf(needle)\n",
    'const idx = text.indexOf(needle)\n',
  )
  assertRuleTriggers(
    'no-string-codepointat-empty-receiver',
    'src/a.mts',
    "const cp = ''.codePointAt(0)\n",
    'const cp = text.codePointAt(0)\n',
  )
  assertRuleTriggers(
    'no-string-replace-empty-receiver',
    'src/a.mts',
    "const s = ''.replace('a', 'b')\n",
    "const s = text.replace('a', 'b')\n",
  )
  assertRuleTriggers(
    'no-reflect-ownkeys-empty-object',
    'src/a.mts',
    'const keys = Reflect.ownKeys({})\n',
    'const keys = Reflect.ownKeys(obj)\n',
  )
  assertRuleTriggers(
    'no-reflect-has-empty-object',
    'src/a.mts',
    "const ok = Reflect.has({}, 'id')\n",
    "const ok = Reflect.has(obj, 'id')\n",
  )
  assertRuleTriggers(
    'no-number-parseint-empty-string',
    'src/a.mts',
    "const n = Number.parseInt('', 10)\n",
    'const n = Number.parseInt(raw, 10)\n',
  )
  assertRuleTriggers(
    'no-number-parsefloat-empty-string',
    'src/a.mts',
    "const n = Number.parseFloat('')\n",
    'const n = Number.parseFloat(raw)\n',
  )
  assertRuleTriggers(
    'no-number-isinteger-nonfinite-literal',
    'src/a.mts',
    'const ok = Number.isInteger(NaN)\n',
    'const ok = Number.isInteger(val)\n',
  )
  assertRuleTriggers(
    'no-math-clz32-one-or-neg-one',
    'src/a.mts',
    'const bits = Math.clz32(1)\n',
    'const bits = Math.clz32(mask)\n',
  )
  assertRuleTriggers(
    'no-math-log2-two-literal',
    'src/a.mts',
    'const v = Math.log2(2)\n',
    'const v = Math.log2(size)\n',
  )
  assertRuleTriggers(
    'no-math-log10-ten-literal',
    'src/a.mts',
    'const v = Math.log10(10)\n',
    'const v = Math.log10(size)\n',
  )
  assertRuleTriggers(
    'no-math-sign-literal',
    'src/a.mts',
    'const s = Math.sign(-1)\n',
    'const s = Math.sign(delta)\n',
  )
  assertRuleTriggers(
    'no-math-cbrt-neg-one',
    'src/a.mts',
    'const v = Math.cbrt(-1)\n',
    'const v = Math.cbrt(delta)\n',
  )
  assertRuleTriggers(
    'no-array-reduceright-empty-literal',
    'src/a.mts',
    'const total = [].reduceRight(fn, 0)\n',
    'const total = items.reduceRight(fn, 0)\n',
  )
  assertRuleTriggers(
    'no-object-getownpropertydescriptors-empty',
    'src/a.mts',
    'const d = Object.getOwnPropertyDescriptors({})\n',
    'const d = Object.getOwnPropertyDescriptors(obj)\n',
  )
  assertRuleTriggers(
    'no-array-iterators-empty-literal',
    'src/a.mts',
    'const it = [].entries()\n',
    'const it = items.entries()\n',
  )
  assertRuleTriggers(
    'no-typed-array-from-empty-string',
    'src/a.mts',
    "const buf = Uint8Array.from('')\n",
    'const buf = new Uint8Array(0)\n',
  )
  assertRuleTriggers(
    'no-new-urlsearchparams-empty-array',
    'src/a.mts',
    'const q = new URLSearchParams([])\n',
    'const q = new URLSearchParams()\n',
  )
  assertRuleTriggers(
    'no-double-primitive-coercion-call',
    'src/a.mts',
    'const ok = Boolean(Boolean(val))\n',
    'const ok = Boolean(val)\n',
  )
})

test('Pass 40 (Loops 781–800) TypeScript degeneracy, self-inheritance & identical-operand logic rules trigger accurately', () => {
  assertRuleTriggers(
    'no-ts-exclude-unknown-second',
    'src/a.mts',
    'type T = Exclude<Kind, unknown>\n',
    'type T = Exclude<Kind, null>\n',
  )
  assertRuleTriggers(
    'no-ts-extract-unknown-second',
    'src/a.mts',
    'type T = Extract<Kind, unknown>\n',
    'type T = Extract<Kind, string>\n',
  )
  assertRuleTriggers(
    'no-ts-extract-unknown-first',
    'src/a.mts',
    'type T = Extract<unknown, string>\n',
    'type T = Extract<Kind, string>\n',
  )
  assertRuleTriggers(
    'no-ts-uppercase-empty-literal',
    'src/a.mts',
    "type T = Uppercase<''>\n",
    "type T = Uppercase<'ok'>\n",
  )
  assertRuleTriggers(
    'no-ts-lowercase-empty-literal',
    'src/a.mts',
    "type T = Lowercase<''>\n",
    "type T = Lowercase<'OK'>\n",
  )
  assertRuleTriggers(
    'no-ts-capitalize-empty-literal',
    'src/a.mts',
    "type T = Capitalize<''>\n",
    "type T = Capitalize<'ok'>\n",
  )
  assertRuleTriggers(
    'no-ts-uncapitalize-empty-literal',
    'src/a.mts',
    "type T = Uncapitalize<''>\n",
    "type T = Uncapitalize<'Ok'>\n",
  )
  assertRuleTriggers(
    'no-ts-omit-keyof-same-ident',
    'src/a.mts',
    'type T = Omit<Config, keyof Config>\n',
    "type T = Omit<Config, 'secret'>\n",
  )
  assertRuleTriggers(
    'no-ts-pick-keyof-same-ident',
    'src/a.mts',
    'type T = Pick<Config, keyof Config>\n',
    "type T = Pick<Config, 'id'>\n",
  )
  assertRuleTriggers(
    'no-ts-interface-self-extends',
    'src/a.mts',
    'interface Item extends Item { id: string }\n',
    'interface Item extends BaseItem { id: string }\n',
  )
  assertRuleTriggers(
    'no-ts-class-self-extends',
    'src/a.mts',
    'class Box extends Box {}\n',
    'class Box extends BaseBox {}\n',
  )
  assertRuleTriggers(
    'no-ts-type-direct-self-alias',
    'src/a.mts',
    'type Cycle = Cycle\n',
    'type Alias = Target\n',
  )
  assertRuleTriggers(
    'no-ts-nonnullable-primitive',
    'src/a.mts',
    'type S = NonNullable<string>\n',
    'type S = NonNullable<string | null>\n',
  )
  assertRuleTriggers(
    'no-ts-noinfer-primitive',
    'src/a.mts',
    'type N = NoInfer<null>\n',
    'type N = NoInfer<Val>\n',
  )
  assertRuleTriggers(
    'no-nullish-coalesce-same-ident',
    'src/a.mts',
    'const v = val ?? val\n',
    'const v = val ?? fallback\n',
  )
  assertRuleTriggers(
    'no-logical-or-same-ident',
    'src/a.mts',
    'const v = val || val\n',
    'const v = val || val.length > 0\n',
  )
  assertRuleTriggers(
    'no-logical-and-same-ident',
    'src/a.mts',
    'const v = val && val\n',
    'const v = val && val !== other\n',
  )
  assertRuleTriggers(
    'no-ternary-identical-ident-branches',
    'src/a.mts',
    'const v = flag ? val : val\n',
    'const v = flag\n  ? entries\n  : entries\n      .map(String)\n',
  )
  assertRuleTriggers(
    'no-double-bang-boolean-call',
    'src/a.mts',
    'const ok = !!Boolean(val)\n',
    'const ok = Boolean(val)\n',
  )
  assertRuleTriggers(
    'no-negated-nullish-coalesce-const',
    'src/a.mts',
    'const v = null ?? undefined\n',
    'const v = input ?? fallback\n',
  )
})

test('Pass 41 (Loops 801–820) ES2025 Set/fromAsync/groupBy, constant JSON.stringify, empty imports & Date rules trigger accurately', () => {
  assertRuleTriggers(
    'no-set-issupersetof-empty-set',
    'src/a.mts',
    'const ok = items.isSupersetOf(new Set())\n',
    'const ok = items.isSupersetOf(required)\n',
  )
  assertRuleTriggers(
    'no-set-isdisjointfrom-empty-set',
    'src/a.mts',
    'const ok = items.isDisjointFrom(new Set())\n',
    'const ok = items.isDisjointFrom(blocked)\n',
  )
  assertRuleTriggers(
    'no-aggregate-error-empty-message',
    'src/a.mts',
    "throw new AggregateError(errs, '')\n",
    "throw new AggregateError(errs, 'Multiple checks failed')\n",
  )
  assertRuleTriggers(
    'no-json-stringify-null-literal',
    'src/a.mts',
    'const s = JSON.stringify(null)\n',
    'const s = JSON.stringify(payload)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-boolean-literal',
    'src/a.mts',
    'const s = JSON.stringify(true)\n',
    'const s = JSON.stringify(payload)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-empty-object',
    'src/a.mts',
    'const s = JSON.stringify({})\n',
    'const s = JSON.stringify(payload)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-empty-array',
    'src/a.mts',
    'const s = JSON.stringify([])\n',
    'const s = JSON.stringify(items)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-empty-string',
    'src/a.mts',
    "const s = JSON.stringify('')\n",
    'const s = JSON.stringify(text)\n',
  )
  assertRuleTriggers(
    'no-import-empty-named-braces',
    'src/a.mts',
    "import {} from './mod.mts'\n",
    "import { run } from './mod.mts'\n",
  )
  assertRuleTriggers(
    'no-array-from-async-empty-string',
    'src/a.mts',
    "const out = await Array.fromAsync('')\n",
    'const out = await Array.fromAsync(stream)\n',
  )
  assertRuleTriggers(
    'no-empty-if-only-block',
    'src/a.mts',
    'if (ready) {}\n',
    'if (ready) { run() }\n',
  )
  assertRuleTriggers(
    'no-void-console-call',
    'src/a.mts',
    "void console.log('hi')\n",
    "console.log('hi')\n",
  )
  assertRuleTriggers(
    'no-set-delete-after-empty-ctor-arg',
    'src/a.mts',
    'const ok = new WeakSet().has(obj)\n',
    'const ok = seen.has(obj)\n',
  )
  assertRuleTriggers(
    'no-weakmap-lookup-after-empty-ctor',
    'src/a.mts',
    'const v = new WeakMap().get(obj)\n',
    'const v = cache.get(obj)\n',
  )
  assertRuleTriggers(
    'no-new-date-nan-arg',
    'src/a.mts',
    'const d = new Date(NaN)\n',
    'const d = new Date(timestamp)\n',
  )
  assertRuleTriggers(
    'no-new-date-undefined-arg',
    'src/a.mts',
    'const d = new Date(undefined)\n',
    'const d = new Date()\n',
  )
  assertRuleTriggers(
    'no-date-utc-empty-call',
    'src/a.mts',
    'const ts = Date.UTC()\n',
    'const ts = Date.UTC(2026, 0, 1)\n',
  )
  assertRuleTriggers(
    'no-array-from-async-empty-array',
    'src/a.mts',
    'const out = await Array.fromAsync([])\n',
    'const out = await Array.fromAsync(iter)\n',
  )
  assertRuleTriggers(
    'no-object-groupby-empty-array',
    'src/a.mts',
    'const g = Object.groupBy([], fn)\n',
    'const g = Object.groupBy(items, fn)\n',
  )
  assertRuleTriggers(
    'no-map-groupby-empty-array',
    'src/a.mts',
    'const g = Map.groupBy([], fn)\n',
    'const g = Map.groupBy(items, fn)\n',
  )
})
