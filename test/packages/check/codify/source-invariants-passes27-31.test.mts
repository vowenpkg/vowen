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

test('Pass 27 (Loops 521–540) Node 26 Request/Response/Headers/Streams/Abort/Buffer/FS/Path rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-new-request-empty-url',
    'src/a.mts',
    "const req = new Request('')\n",
    "const req = new Request('https://example.com')\n",
  )
  assertRuleTriggers(
    'no-new-response-null-body-status',
    'src/a.mts',
    "const res = new Response('ok', { status: 204 })\n",
    'const res = new Response(null, { status: 204 })\n',
  )
  assertRuleTriggers(
    'no-new-headers-empty-object',
    'src/a.mts',
    'const h = new Headers({})\n',
    'const h = new Headers()\n',
  )
  assertRuleTriggers(
    'no-formdata-empty-key',
    'src/a.mts',
    "formData.append('', value)\n",
    "formData.append('name', value)\n",
  )
  assertRuleTriggers(
    'no-transform-stream-empty-arg',
    'src/a.mts',
    'const ts = new TransformStream({})\n',
    'const ts = new TransformStream()\n',
  )
  assertRuleTriggers(
    'no-url-searchparams-empty-object',
    'src/a.mts',
    'const q = new URLSearchParams({})\n',
    'const q = new URLSearchParams()\n',
  )
  assertRuleTriggers(
    'no-url-searchparams-empty-string',
    'src/a.mts',
    "const q = new URLSearchParams('')\n",
    'const q = new URLSearchParams()\n',
  )
  assertRuleTriggers(
    'no-abort-controller-abort-undefined',
    'src/a.mts',
    'controller.abort(undefined)\n',
    'controller.abort()\n',
  )
  assertRuleTriggers(
    'no-text-encoder-encodeinto-empty',
    'src/a.mts',
    "encoder.encodeInto('', out)\n",
    'encoder.encodeInto(text, out)\n',
  )
  assertRuleTriggers(
    'no-blob-array-single-empty-string',
    'src/a.mts',
    "const b = new Blob([''])\n",
    'const b = new Blob()\n',
  )
  assertRuleTriggers(
    'no-event-emitter-on-empty-event',
    'src/a.mts',
    "emitter.on('', onData)\n",
    "emitter.on('data', onData)\n",
  )
  assertRuleTriggers(
    'no-buffer-concat-negative-total-len',
    'src/a.mts',
    'const b = Buffer.concat(chunks, -1)\n',
    'const b = Buffer.concat(chunks)\n',
  )
  assertRuleTriggers(
    'no-fs-writefile-null-data',
    'src/a.mts',
    'writeFileSync(target, null)\n',
    "writeFileSync(target, 'ok')\n",
  )
  assertRuleTriggers(
    'no-fs-appendfile-empty-string',
    'src/a.mts',
    "appendFileSync(logFile, '')\n",
    "appendFileSync(logFile, line + '\\n')\n",
  )
  assertRuleTriggers(
    'no-fs-mkdtemp-empty-prefix',
    'src/a.mts',
    "const dir = mkdtempSync('')\n",
    "const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-'))\n",
  )
  assertRuleTriggers(
    'no-fs-readdir-empty-path',
    'src/a.mts',
    "const items = readdirSync('')\n",
    'const items = readdirSync(dir)\n',
  )
  assertRuleTriggers(
    'no-fs-stat-empty-path',
    'src/a.mts',
    "const st = statSync('')\n",
    'const st = statSync(target)\n',
  )
  assertRuleTriggers(
    'no-path-isabsolute-empty-string',
    'src/a.mts',
    "const abs = path.isAbsolute('')\n",
    'const abs = path.isAbsolute(target)\n',
  )
  assertRuleTriggers(
    'no-path-format-empty-object',
    'src/a.mts',
    'const p = path.format({})\n',
    'const p = path.format(parts)\n',
  )
  assertRuleTriggers(
    'no-path-parse-empty-string',
    'src/a.mts',
    "const parsed = path.parse('')\n",
    'const parsed = path.parse(target)\n',
  )
})

test('Pass 28 (Loops 541–560) SaaS/webhook secret bans, JWT alg:none, crypto verify/PBKDF2 & header/TLS rules trigger accurately', () => {
  const fakeStripe = `${'rk_'}${'live_'}${'A'.repeat(24)}`
  const fakeSendgrid = `${'SG'}.${'A'.repeat(20)}.${'B'.repeat(24)}`
  const fakeTwilio = `${'SK'}${'a'.repeat(32)}`
  const fakeMailgun = `${'key-'}${'b'.repeat(32)}`
  const fakeDiscord = `${'https://'}${'discord.com/api/webhooks/123456789/abcdef123456'}`
  const fakeSlack = `${'https://'}${'hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXX'}`
  const fakeGhPat = `${'github_'}${'pat_'}${'A'.repeat(36)}`
  const fakeLinear = `${'lin_'}${'api_'}${'A'.repeat(24)}`
  const fakeVercel = `${'vcp'}_${'A'.repeat(24)}`
  const fakeSupa = `${'sb_'}${'secret_'}${'A'.repeat(24)}`
  const fakeDo = `${'dop_'}${'v1_'}${'a'.repeat(64)}`
  const fakeDbx = `${'da'}${'pi'}${'c'.repeat(32)}`

  assertRuleTriggers(
    'no-hardcoded-stripe-restricted-key',
    'src/a.mts',
    `const key = '${fakeStripe}'\n`,
    "const key = process.env.STRIPE_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-sendgrid-api-key',
    'src/a.mts',
    `const key = '${fakeSendgrid}'\n`,
    "const key = process.env.SENDGRID_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-twilio-api-key',
    'src/a.mts',
    `const key = '${fakeTwilio}'\n`,
    "const key = process.env.TWILIO_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-mailgun-api-key',
    'src/a.mts',
    `const key = '${fakeMailgun}'\n`,
    "const key = process.env.MAILGUN_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-discord-webhook-url',
    'src/a.mts',
    `const url = '${fakeDiscord}'\n`,
    "const url = process.env.DISCORD_WEBHOOK ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-slack-webhook-url',
    'src/a.mts',
    `const url = '${fakeSlack}'\n`,
    "const url = process.env.SLACK_WEBHOOK ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-github-fine-grained-pat',
    'src/a.mts',
    `const tok = '${fakeGhPat}'\n`,
    "const tok = process.env.GITHUB_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-linear-api-key',
    'src/a.mts',
    `const key = '${fakeLinear}'\n`,
    "const key = process.env.LINEAR_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-vercel-token',
    'src/a.mts',
    `const tok = '${fakeVercel}'\n`,
    "const tok = process.env.VERCEL_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-supabase-secret-key',
    'src/a.mts',
    `const key = '${fakeSupa}'\n`,
    "const key = process.env.SUPABASE_SECRET ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-digitalocean-token',
    'src/a.mts',
    `const tok = '${fakeDo}'\n`,
    "const tok = process.env.DO_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-databricks-token',
    'src/a.mts',
    `const tok = '${fakeDbx}'\n`,
    "const tok = process.env.DATABRICKS_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-jwt-alg-none',
    'src/a.mts',
    "const opts = { algorithm: 'none' }\n",
    "const opts = { algorithm: 'ES256' }\n",
  )
  assertRuleTriggers(
    'no-crypto-weak-verify-digest',
    'src/a.mts',
    "const v = createVerify('RSA-SHA1')\n",
    "const v = createVerify('RSA-SHA256')\n",
  )
  assertRuleTriggers(
    'no-crypto-random-fill-zero',
    'src/a.mts',
    'randomFillSync(buf, 0, 0)\n',
    'randomFillSync(buf, 0, 32)\n',
  )
  assertRuleTriggers(
    'no-crypto-pbkdf2-zero-keylen',
    'src/a.mts',
    "pbkdf2Sync(pw, salt, 600000, 0, 'sha256')\n",
    "pbkdf2Sync(pw, salt, 600000, 32, 'sha256')\n",
  )
  assertRuleTriggers(
    'no-csp-unsafe-inline-script',
    'src/a.mts',
    'const csp = "script-src \'unsafe-inline\'"\n',
    'const csp = "script-src \'self\'"\n',
  )
  assertRuleTriggers(
    'no-cookie-httponly-false',
    'src/a.mts',
    'const cookie = { httpOnly: false, secure: true }\n',
    'const cookie = { httpOnly: true, secure: true }\n',
  )
  assertRuleTriggers(
    'no-x-powered-by-header-set',
    'src/a.mts',
    "res.setHeader('X-Powered-By', 'vowen')\n",
    "res.setHeader('Content-Type', 'application/json')\n",
  )
  assertRuleTriggers(
    'no-npm-strict-ssl-false',
    'src/a.mts',
    "const args = ['install', '--strict-ssl=false']\n",
    "const args = ['install', '--frozen-lockfile']\n",
  )
})

test('Pass 29 (Loops 561–580) V8 perf empty-array, Object lock nesting, string empty ops, Math & Number.isNaN rules trigger accurately', () => {
  assertRuleTriggers(
    'no-array-flatmap-empty-literal',
    'src/a.mts',
    'const res = [].flatMap(fn)\n',
    'const res = items.flatMap(fn)\n',
  )
  assertRuleTriggers(
    'no-array-findindex-empty-literal',
    'src/a.mts',
    'const idx = [].findIndex(fn)\n',
    'const idx = items.findIndex(fn)\n',
  )
  assertRuleTriggers(
    'no-array-findlast-empty-literal',
    'src/a.mts',
    'const hit = [].findLast(fn)\n',
    'const hit = items.findLast(fn)\n',
  )
  assertRuleTriggers(
    'no-array-findlastindex-empty-literal',
    'src/a.mts',
    'const idx = [].findLastIndex(fn)\n',
    'const idx = items.findLastIndex(fn)\n',
  )
  assertRuleTriggers(
    'no-array-lastindexof-empty-literal',
    'src/a.mts',
    'const idx = [].lastIndexOf(target)\n',
    'const idx = items.lastIndexOf(target)\n',
  )
  assertRuleTriggers(
    'no-array-tospliced-empty-no-insert',
    'src/a.mts',
    'const res = [].toSpliced(0, 1)\n',
    'const res = items.toSpliced(0, 1)\n',
  )
  assertRuleTriggers(
    'no-object-freeze-double-call',
    'src/a.mts',
    'const o = Object.freeze(Object.freeze(cfg))\n',
    'const o = Object.freeze(cfg)\n',
  )
  assertRuleTriggers(
    'no-object-seal-double-call',
    'src/a.mts',
    'const o = Object.seal(Object.seal(cfg))\n',
    'const o = Object.seal(cfg)\n',
  )
  assertRuleTriggers(
    'no-object-preventextensions-double-call',
    'src/a.mts',
    'const o = Object.preventExtensions(Object.preventExtensions(cfg))\n',
    'const o = Object.preventExtensions(cfg)\n',
  )
  assertRuleTriggers(
    'no-string-concat-empty-arg',
    'src/a.mts',
    "const s = text.concat('')\n",
    'const s = text.concat(suffix)\n',
  )
  assertRuleTriggers(
    'no-string-indexof-empty-literal',
    'src/a.mts',
    "const idx = text.indexOf('')\n",
    "const idx = text.indexOf(':')\n",
  )
  assertRuleTriggers(
    'no-string-lastindexof-empty-literal',
    'src/a.mts',
    "const idx = text.lastIndexOf('')\n",
    "const idx = text.lastIndexOf('/')\n",
  )
  assertRuleTriggers(
    'no-math-cos-zero-literal',
    'src/a.mts',
    'const v = Math.cos(0)\n',
    'const v = Math.cos(theta)\n',
  )
  assertRuleTriggers(
    'no-math-cosh-zero-literal',
    'src/a.mts',
    'const v = Math.cosh(0)\n',
    'const v = Math.cosh(x)\n',
  )
  assertRuleTriggers(
    'no-math-log1p-zero-literal',
    'src/a.mts',
    'const v = Math.log1p(0)\n',
    'const v = Math.log1p(delta)\n',
  )
  assertRuleTriggers(
    'no-math-expm1-zero-literal',
    'src/a.mts',
    'const v = Math.expm1(0)\n',
    'const v = Math.expm1(delta)\n',
  )
  assertRuleTriggers(
    'no-math-cbrt-zero-or-one',
    'src/a.mts',
    'const v = Math.cbrt(1)\n',
    'const v = Math.cbrt(n)\n',
  )
  assertRuleTriggers(
    'no-math-sqrt-zero-or-one',
    'src/a.mts',
    'const v = Math.sqrt(1)\n',
    'const v = Math.sqrt(n)\n',
  )
  assertRuleTriggers(
    'no-math-log2-log10-one-literal',
    'src/a.mts',
    'const v = Math.log2(1)\n',
    'const v = Math.log2(size)\n',
  )
  assertRuleTriggers(
    'no-number-is-nan-literal',
    'src/a.mts',
    'const bad = Number.isNaN(42)\n',
    'const bad = Number.isNaN(val)\n',
  )
})

test('Pass 30 (Loops 581–600) TypeScript utility/never/NoInfer/keyof & identity shift/arith rules trigger accurately', () => {
  assertRuleTriggers(
    'no-ts-capitalize-of-capitalize',
    'src/a.mts',
    'type C = Capitalize<Capitalize<Name>>\n',
    'type C = Capitalize<Name>\n',
  )
  assertRuleTriggers(
    'no-ts-uncapitalize-of-uncapitalize',
    'src/a.mts',
    'type U = Uncapitalize<Uncapitalize<Name>>\n',
    'type U = Uncapitalize<Name>\n',
  )
  assertRuleTriggers(
    'no-ts-constructor-parameters-never',
    'src/a.mts',
    'type P = ConstructorParameters<never>\n',
    'type P = ConstructorParameters<typeof Date>\n',
  )
  assertRuleTriggers(
    'no-ts-instance-type-never',
    'src/a.mts',
    'type I = InstanceType<never>\n',
    'type I = InstanceType<typeof Date>\n',
  )
  assertRuleTriggers(
    'no-ts-this-parameter-type-never',
    'src/a.mts',
    'type T = ThisParameterType<never>\n',
    'type T = ThisParameterType<typeof run>\n',
  )
  assertRuleTriggers(
    'no-ts-omit-this-parameter-never',
    'src/a.mts',
    'type O = OmitThisParameter<never>\n',
    'type O = OmitThisParameter<typeof run>\n',
  )
  assertRuleTriggers(
    'no-ts-required-never',
    'src/a.mts',
    'type R = Required<never>\n',
    'type R = Required<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-exclude-never-first',
    'src/a.mts',
    'type E = Exclude<never, string>\n',
    'type E = Exclude<Kind, string>\n',
  )
  assertRuleTriggers(
    'no-ts-extract-never-first',
    'src/a.mts',
    'type E = Extract<never, string>\n',
    'type E = Extract<Kind, string>\n',
  )
  assertRuleTriggers(
    'no-ts-nonnullable-never',
    'src/a.mts',
    'type N = NonNullable<never>\n',
    'type N = NonNullable<Val>\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-primitive',
    'src/a.mts',
    'type A = Awaited<string>\n',
    'type A = Awaited<Promise<string>>\n',
  )
  assertRuleTriggers(
    'no-ts-keyof-any',
    'src/a.mts',
    'type K = keyof any\n',
    'type K = PropertyKey\n',
  )
  assertRuleTriggers(
    'no-ts-keyof-unknown',
    'src/a.mts',
    'type K = keyof unknown\n',
    'type K = keyof Config\n',
  )
  assertRuleTriggers(
    'no-ts-noinfer-never',
    'src/a.mts',
    'type N = NoInfer<never>\n',
    'type N = NoInfer<Val>\n',
  )
  assertRuleTriggers(
    'no-ts-noinfer-of-noinfer',
    'src/a.mts',
    'type N = NoInfer<NoInfer<Val>>\n',
    'type N = NoInfer<Val>\n',
  )
  assertRuleTriggers(
    'no-ts-partial-never',
    'src/a.mts',
    'type P = Partial<never>\n',
    'type P = Partial<Config>\n',
  )
  assertRuleTriggers(
    'no-shift-by-zero-literal',
    'src/a.mts',
    'const n = val << 0\n',
    'const n = Math.trunc(val)\n',
  )
  assertRuleTriggers(
    'no-modulo-by-one-literal',
    'src/a.mts',
    'const r = count % 1\n',
    'const r = count % 2\n',
  )
  assertRuleTriggers(
    'no-multiply-by-one-literal',
    'src/a.mts',
    'const n = count * 1\n',
    'const n = count * 2\n',
  )
  assertRuleTriggers(
    'no-divide-by-one-literal',
    'src/a.mts',
    'const n = count / 1\n',
    'const n = count / 2\n',
  )
})

test('Pass 31 (Loops 601–620) Promise/async/Set/Map/Error/JSON/control-flow/export rules trigger accurately', () => {
  assertRuleTriggers(
    'no-promise-with-resolvers-unused',
    'src/a.mts',
    'Promise.withResolvers()\n',
    'const deferred = Promise.withResolvers<void>()\n',
  )
  assertRuleTriggers(
    'no-promise-try-empty-call',
    'src/a.mts',
    'const p = Promise.try()\n',
    'const p = Promise.try(() => work())\n',
  )
  assertRuleTriggers(
    'no-async-iife-empty-body',
    'src/a.mts',
    '(async () => {})()\n',
    '(async () => { await run() })()\n',
  )
  assertRuleTriggers(
    'no-unused-new-set-statement',
    'src/a.mts',
    'new Set()\n',
    'const seen = new Set<string>()\n',
  )
  assertRuleTriggers(
    'no-unused-new-map-statement',
    'src/a.mts',
    'new Map()\n',
    'const cache = new Map<string, number>()\n',
  )
  assertRuleTriggers(
    'no-throw-array-literal',
    'src/a.mts',
    'throw [err1, err2]\n',
    "throw new AggregateError([err1, err2], 'failed')\n",
  )
  assertRuleTriggers(
    'no-throw-regex-literal',
    'src/a.mts',
    'throw /boom/\n',
    "throw new Error('boom')\n",
  )
  assertRuleTriggers(
    'no-error-cause-null-literal',
    'src/a.mts',
    "throw new Error('failed', { cause: null })\n",
    "throw new Error('failed', { cause: err })\n",
  )
  assertRuleTriggers(
    'no-error-capture-stack-trace-empty',
    'src/a.mts',
    'Error.captureStackTrace()\n',
    'Error.captureStackTrace(this, CustomError)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-zero-space',
    'src/a.mts',
    'const s = JSON.stringify(obj, null, 0)\n',
    'const s = JSON.stringify(obj)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-empty-string-space',
    'src/a.mts',
    "const s = JSON.stringify(obj, null, '')\n",
    'const s = JSON.stringify(obj)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-empty-call',
    'src/a.mts',
    'const s = JSON.stringify()\n',
    'const s = JSON.stringify(obj)\n',
  )
  assertRuleTriggers(
    'no-json-parse-empty-call',
    'src/a.mts',
    'const v = JSON.parse()\n',
    'const v = JSON.parse(raw)\n',
  )
  assertRuleTriggers(
    'no-console-info-empty-call',
    'src/a.mts',
    'console.info()\n',
    "console.info('ready')\n",
  )
  assertRuleTriggers(
    'no-if-false-literal-branch',
    'src/a.mts',
    'if (false) { run() }\n',
    'if (enabled) { run() }\n',
  )
  assertRuleTriggers(
    'no-if-true-literal-branch',
    'src/a.mts',
    'if (true) { run() }\n',
    'if (enabled) { run() }\n',
  )
  assertRuleTriggers(
    'no-while-false-literal-loop',
    'src/a.mts',
    'while (false) { run() }\n',
    'while (pending) { run() }\n',
  )
  assertRuleTriggers(
    'no-for-infinite-empty-block',
    'src/a.mts',
    'for (;;) {}\n',
    'for (let i = 0; i < 3; i += 1) { run(i) }\n',
  )
  assertRuleTriggers(
    'no-for-of-empty-array-literal',
    'src/a.mts',
    'for (const item of []) { run(item) }\n',
    'for (const item of items) { run(item) }\n',
  )
  assertRuleTriggers(
    'no-export-default-undefined',
    'src/a.mts',
    'export default undefined\n',
    'export const ready = true\n',
  )
})
