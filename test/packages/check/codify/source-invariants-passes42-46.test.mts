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

test('Pass 42 (Loops 821–840) Node 26 URL.parse/AbortSignal/Crypto/Buffer/FS/ChildProcess/DNS/URI rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-url-parse-static-empty',
    'src/a.mts',
    "const u = URL.parse('')\n",
    'const u = URL.parse(raw)\n',
  )
  assertRuleTriggers(
    'no-new-abort-signal-ctor',
    'src/a.mts',
    'const s = new AbortSignal()\n',
    'const { signal } = new AbortController()\n',
  )
  assertRuleTriggers(
    'no-crypto-scrypt-zero-keylen',
    'src/a.mts',
    'const k = scryptSync(pw, salt, 0)\n',
    'const k = scryptSync(pw, salt, 32)\n',
  )
  assertRuleTriggers(
    'no-crypto-create-hash-empty-algo',
    'src/a.mts',
    "const h = createHash('')\n",
    "const h = createHash('sha256')\n",
  )
  assertRuleTriggers(
    'no-crypto-hkdf-zero-keylen',
    'src/a.mts',
    "const k = hkdfSync('sha256', ikm, salt, info, 0)\n",
    "const k = hkdfSync('sha256', ikm, salt, info, 32)\n",
  )
  assertRuleTriggers(
    'no-buffer-isbuffer-literal',
    'src/a.mts',
    'const ok = Buffer.isBuffer(null)\n',
    'const ok = Buffer.isBuffer(chunk)\n',
  )
  assertRuleTriggers(
    'no-zlib-crc32-empty-string',
    'src/a.mts',
    "const c = crc32('')\n",
    'const c = crc32(data)\n',
  )
  assertRuleTriggers(
    'no-fs-glob-empty-pattern',
    'src/a.mts',
    "const files = globSync('')\n",
    "const files = globSync('src/**/*.mts')\n",
  )
  assertRuleTriggers(
    'no-fs-opendir-empty-path',
    'src/a.mts',
    "const dir = opendirSync('')\n",
    'const dir = opendirSync(rootDir)\n',
  )
  assertRuleTriggers(
    'no-fs-statfs-empty-path',
    'src/a.mts',
    "const st = statfsSync('')\n",
    'const st = statfsSync(rootDir)\n',
  )
  assertRuleTriggers(
    'no-fs-create-stream-empty-path',
    'src/a.mts',
    "const rs = createReadStream('')\n",
    'const rs = createReadStream(filePath)\n',
  )
  assertRuleTriggers(
    'no-child-process-spawn-empty-cmd',
    'src/a.mts',
    "spawnSync('')\n",
    "spawnSync('git', ['status'])\n",
  )
  assertRuleTriggers(
    'no-child-process-execfile-empty-cmd',
    'src/a.mts',
    "execFileSync('')\n",
    "execFileSync('git', ['status'])\n",
  )
  assertRuleTriggers(
    'no-child-process-exec-empty-cmd',
    'src/a.mts',
    "execSync('')\n",
    "execSync('git status')\n",
  )
  assertRuleTriggers(
    'no-child-process-fork-empty-path',
    'src/a.mts',
    "fork('')\n",
    "fork('./worker.mts')\n",
  )
  assertRuleTriggers(
    'no-dns-resolve-empty-host',
    'src/a.mts',
    "dns.resolve4('', cb)\n",
    'dns.resolve4(host, cb)\n',
  )
  assertRuleTriggers(
    'no-performance-clear-empty-name',
    'src/a.mts',
    "performance.clearMarks('')\n",
    'performance.clearMarks()\n',
  )
  assertRuleTriggers(
    'no-structured-clone-function-or-symbol',
    'src/a.mts',
    'const c = structuredClone(() => 1)\n',
    'const c = structuredClone(payload)\n',
  )
  assertRuleTriggers(
    'no-atob-btoa-empty-string',
    'src/a.mts',
    "const s = btoa('')\n",
    'const s = btoa(text)\n',
  )
  assertRuleTriggers(
    'no-encode-decode-uri-empty-string',
    'src/a.mts',
    "const s = encodeURIComponent('')\n",
    'const s = encodeURIComponent(param)\n',
  )
})

test('Pass 43 (Loops 841–860) AI/CI/APM/payment secret bans & GCP/LDAP/TLS rules trigger accurately', () => {
  const fakeOpenRouter = `${'sk-or'}-v1-${'a'.repeat(48)}`
  const fakeSvcAcct = `${'sk-svc'}${'acct-'}${'A'.repeat(36)}`
  const fakeLangSmith = `${'lsv2'}_pt_${'a'.repeat(32)}_${'b'.repeat(10)}`
  const fakePinecone = `${'pcsk'}_${'A'.repeat(36)}`
  const fakeTavily = `${'tvly'}-dev-${'A'.repeat(28)}`
  const fakeE2b = `${'e2b'}_${'a'.repeat(40)}`
  const fakeCerebras = `${'csk'}-${'A'.repeat(36)}`
  const fakeFireworks = `${'fw'}_${'A'.repeat(28)}`
  const fakeGitlabRunner = `${'glrt'}-${'A'.repeat(24)}`
  const fakeNewRelic = `${'NRAK'}-${'A'.repeat(27)}`
  const fakeDynatrace = `${'dt0c01'}.${'A'.repeat(24)}.${'B'.repeat(48)}`
  const fakeRazorpay = `${'rzp'}_live_${'A'.repeat(18)}`
  const fakeFlw = `${'FLWSECK'}-${'a'.repeat(32)}-X`
  const fakeBuildkite = `${'bkua'}_${'a'.repeat(40)}`
  const fakeCloudinary = `${'cloudinary'}://123456:${'A'.repeat(20)}@demo`
  const fakeVaultLegacy = `${'s'}.${'A'.repeat(24)}`

  assertRuleTriggers(
    'no-hardcoded-openrouter-api-key',
    'src/a.mts',
    `const k = '${fakeOpenRouter}'\n`,
    "const k = process.env.OPENROUTER_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-openai-svcacct-key',
    'src/a.mts',
    `const k = '${fakeSvcAcct}'\n`,
    "const k = process.env.OPENAI_SVCACCT_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-langsmith-api-key',
    'src/a.mts',
    `const k = '${fakeLangSmith}'\n`,
    "const k = process.env.LANGSMITH_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-pinecone-api-key',
    'src/a.mts',
    `const k = '${fakePinecone}'\n`,
    "const k = process.env.PINECONE_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-tavily-api-key',
    'src/a.mts',
    `const k = '${fakeTavily}'\n`,
    "const k = process.env.TAVILY_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-e2b-api-key',
    'src/a.mts',
    `const k = '${fakeE2b}'\n`,
    "const k = process.env.E2B_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-cerebras-api-key',
    'src/a.mts',
    `const k = '${fakeCerebras}'\n`,
    "const k = process.env.CEREBRAS_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-fireworks-api-key',
    'src/a.mts',
    `const k = '${fakeFireworks}'\n`,
    "const k = process.env.FIREWORKS_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-gitlab-runner-token',
    'src/a.mts',
    `const t = '${fakeGitlabRunner}'\n`,
    "const t = process.env.GITLAB_RUNNER_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-newrelic-api-key',
    'src/a.mts',
    `const k = '${fakeNewRelic}'\n`,
    "const k = process.env.NEW_RELIC_API_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-dynatrace-token',
    'src/a.mts',
    `const t = '${fakeDynatrace}'\n`,
    "const t = process.env.DYNATRACE_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-razorpay-live-key',
    'src/a.mts',
    `const k = '${fakeRazorpay}'\n`,
    "const k = process.env.RAZORPAY_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-flutterwave-live-key',
    'src/a.mts',
    `const k = '${fakeFlw}'\n`,
    "const k = process.env.FLW_SECRET_KEY ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-amqp-ftp-credentials',
    'src/a.mts',
    "const url = 'amqp://guest:secret@broker.internal'\n",
    "const url = process.env.AMQP_URL ?? ''\n",
  )
  assertRuleTriggers(
    'no-gcp-metadata-http-endpoint',
    'src/a.mts',
    "const url = 'http://metadata.google.internal/computeMetadata/v1/'\n",
    "const url = 'https://example.com/health'\n",
  )
  assertRuleTriggers(
    'no-hardcoded-buildkite-token',
    'src/a.mts',
    `const t = '${fakeBuildkite}'\n`,
    "const t = process.env.BUILDKITE_TOKEN ?? ''\n",
  )
  assertRuleTriggers(
    'no-tls-reject-unauthorized-null',
    'src/a.mts',
    'const opts = { rejectUnauthorized: null }\n',
    'const opts = { rejectUnauthorized: true }\n',
  )
  assertRuleTriggers(
    'no-plaintext-ldap-url',
    'src/a.mts',
    "const url = 'ldap://dir.example.com'\n",
    "const url = 'ldaps://dir.example.com'\n",
  )
  assertRuleTriggers(
    'no-hardcoded-cloudinary-url',
    'src/a.mts',
    `const url = '${fakeCloudinary}'\n`,
    "const url = process.env.CLOUDINARY_URL ?? ''\n",
  )
  assertRuleTriggers(
    'no-hardcoded-vault-root-token',
    'src/a.mts',
    `const tok = '${fakeVaultLegacy}'\n`,
    "const tok = process.env.VAULT_TOKEN ?? ''\n",
  )
})

test('Pass 44 (Loops 861–880) V8 perf extended TypedArray/Math/Object/String/Buffer rules trigger accurately', () => {
  assertRuleTriggers(
    'no-extra-typed-array-of-empty',
    'src/a.mts',
    'const a = Float32Array.of()\n',
    'const a = new Float32Array(0)\n',
  )
  assertRuleTriggers(
    'no-extra-typed-array-from-empty',
    'src/a.mts',
    'const a = Uint32Array.from([])\n',
    'const a = new Uint32Array(0)\n',
  )
  assertRuleTriggers(
    'no-arraybuffer-isview-literal',
    'src/a.mts',
    'const ok = ArrayBuffer.isView(null)\n',
    'const ok = ArrayBuffer.isView(val)\n',
  )
  assertRuleTriggers(
    'no-math-hypot-empty-call',
    'src/a.mts',
    'const d = Math.hypot()\n',
    'const d = Math.hypot(dx, dy)\n',
  )
  assertRuleTriggers(
    'no-array-tospliced-empty-call',
    'src/a.mts',
    'const a = [].toSpliced()\n',
    'const a = items.toSpliced(0, 1)\n',
  )
  assertRuleTriggers(
    'no-math-fround-zero-or-one',
    'src/a.mts',
    'const f = Math.fround(0)\n',
    'const f = Math.fround(val)\n',
  )
  assertRuleTriggers(
    'no-math-abs-zero-literal',
    'src/a.mts',
    'const n = Math.abs(-0)\n',
    'const n = Math.abs(delta)\n',
  )
  assertRuleTriggers(
    'no-math-abs-negative-literal',
    'src/a.mts',
    'const n = Math.abs(-42)\n',
    'const n = Math.abs(delta)\n',
  )
  assertRuleTriggers(
    'no-array-tostring-empty-literal',
    'src/a.mts',
    'const s = [].toString()\n',
    'const s = items.toString()\n',
  )
  assertRuleTriggers(
    'no-number-isfinite-number-nan',
    'src/a.mts',
    'const ok = Number.isFinite(Number.NaN)\n',
    'const ok = Number.isFinite(val)\n',
  )
  assertRuleTriggers(
    'no-number-isnan-number-nan',
    'src/a.mts',
    'const ok = Number.isNaN(Number.NaN)\n',
    'const ok = Number.isNaN(val)\n',
  )
  assertRuleTriggers(
    'no-object-isfrozen-primitive-literal',
    'src/a.mts',
    'const ok = Object.isFrozen(null)\n',
    'const ok = Object.isFrozen(cfg)\n',
  )
  assertRuleTriggers(
    'no-object-isextensible-primitive-literal',
    'src/a.mts',
    'const ok = Object.isExtensible(null)\n',
    'const ok = Object.isExtensible(cfg)\n',
  )
  assertRuleTriggers(
    'no-object-keys-null-proto-empty',
    'src/a.mts',
    'const keys = Object.keys({ __proto__: null })\n',
    'const keys = Object.keys(map)\n',
  )
  assertRuleTriggers(
    'no-string-substring-empty-receiver',
    'src/a.mts',
    "const s = ''.substring(0, 2)\n",
    'const s = text.substring(0, 2)\n',
  )
  assertRuleTriggers(
    'no-array-tolocalestring-empty-literal',
    'src/a.mts',
    'const s = [].toLocaleString()\n',
    'const s = items.toLocaleString()\n',
  )
  assertRuleTriggers(
    'no-string-normalize-empty-receiver',
    'src/a.mts',
    "const s = ''.normalize('NFC')\n",
    "const s = text.normalize('NFC')\n",
  )
  assertRuleTriggers(
    'no-string-localecompare-self-ident',
    'src/a.mts',
    'const cmp = name.localeCompare(name)\n',
    'const cmp = left.localeCompare(right)\n',
  )
  assertRuleTriggers(
    'no-typed-array-empty-ctor-subarray',
    'src/a.mts',
    'const empty = new Uint8Array(0).subarray(0)\n',
    'const empty = bytes.subarray(0, 4)\n',
  )
  assertRuleTriggers(
    'no-buffer-alloc-zero-method-noop',
    'src/a.mts',
    'const empty = Buffer.alloc(0).toString()\n',
    'const text = buf.toString()\n',
  )
})

test('Pass 45 (Loops 881–900) TypeScript utility degeneracy & constant literal comparison rules trigger accurately', () => {
  assertRuleTriggers(
    'no-ts-omit-unknown-target',
    'src/a.mts',
    "type T = Omit<unknown, 'id'>\n",
    "type T = Omit<Config, 'id'>\n",
  )
  assertRuleTriggers(
    'no-ts-pick-unknown-target',
    'src/a.mts',
    "type T = Pick<unknown, 'id'>\n",
    "type T = Pick<Config, 'id'>\n",
  )
  assertRuleTriggers(
    'no-ts-readonly-of-readonlyset',
    'src/a.mts',
    'type T = Readonly<ReadonlySet<string>>\n',
    'type T = ReadonlySet<string>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-of-readonlymap',
    'src/a.mts',
    'type T = Readonly<ReadonlyMap<string, number>>\n',
    'type T = ReadonlyMap<string, number>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-of-readonly-array-syntax',
    'src/a.mts',
    'type T = Readonly<readonly string[]>\n',
    'type T = readonly string[]\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-promise-never',
    'src/a.mts',
    'type T = Awaited<Promise<never>>\n',
    'type T = Awaited<Promise<Config>>\n',
  )
  assertRuleTriggers(
    'no-ts-nonnullable-null-undefined-union',
    'src/a.mts',
    'type T = NonNullable<null | undefined>\n',
    'type T = NonNullable<string | null>\n',
  )
  assertRuleTriggers(
    'no-ts-exclude-disjoint-primitives',
    'src/a.mts',
    'type T = Exclude<string, number>\n',
    'type T = Exclude<Kind, number>\n',
  )
  assertRuleTriggers(
    'no-ts-keyof-unit-primitive',
    'src/a.mts',
    'type K = keyof null\n',
    'type K = keyof Config\n',
  )
  assertRuleTriggers(
    'no-ts-extract-disjoint-primitives',
    'src/a.mts',
    'type T = Extract<string, number>\n',
    'type T = Extract<Kind, number>\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-promise-primitive',
    'src/a.mts',
    'type T = Awaited<Promise<string>>\n',
    'type T = Awaited<Promise<Config>>\n',
  )
  assertRuleTriggers(
    'no-ts-partial-empty-object',
    'src/a.mts',
    'type T = Partial<{}>\n',
    'type T = Partial<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-required-empty-object',
    'src/a.mts',
    'type T = Required<{}>\n',
    'type T = Required<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-empty-object',
    'src/a.mts',
    'type T = Readonly<{}>\n',
    'type T = Readonly<Config>\n',
  )
  assertRuleTriggers(
    'no-const-number-lt-gt-self',
    'src/a.mts',
    'const ok = 0 < 0\n',
    'const ok = count < 10\n',
  )
  assertRuleTriggers(
    'no-const-instanceof-primitive-literal',
    'src/a.mts',
    'const ok = null instanceof Error\n',
    'const ok = err instanceof Error\n',
  )
  assertRuleTriggers(
    'no-const-boolean-equality-literal',
    'src/a.mts',
    'const ok = true === false\n',
    'const ok = ready === expected\n',
  )
  assertRuleTriggers(
    'no-const-null-undefined-strict-eq',
    'src/a.mts',
    'const ok = null === undefined\n',
    'const ok = val === undefined\n',
  )
  assertRuleTriggers(
    'no-const-number-self-equality',
    'src/a.mts',
    'const ok = 0 === 0\n',
    'const ok = count === 0\n',
  )
  assertRuleTriggers(
    'no-const-empty-string-equality',
    'src/a.mts',
    "const ok = '' === ''\n",
    "const ok = raw === ''\n",
  )
})

test('Pass 46 (Loops 901–920) Scheduler/JSON/RegExp/Error/dead-branch/unused-WebAPI & export rules trigger accurately', () => {
  assertRuleTriggers(
    'no-promise-try-non-function-literal',
    'src/a.mts',
    'const p = Promise.try(null)\n',
    'const p = Promise.try(() => work())\n',
  )
  assertRuleTriggers(
    'no-queuemicrotask-non-function',
    'src/a.mts',
    'queueMicrotask(null)\n',
    'queueMicrotask(() => flush())\n',
  )
  assertRuleTriggers(
    'no-process-nexttick-non-function',
    'src/a.mts',
    'process.nextTick(null)\n',
    'process.nextTick(() => flush())\n',
  )
  assertRuleTriggers(
    'no-setimmediate-non-function',
    'src/a.mts',
    'setImmediate(null)\n',
    'setImmediate(() => flush())\n',
  )
  assertRuleTriggers(
    'no-json-stringify-nonfinite-literal',
    'src/a.mts',
    'const s = JSON.stringify(NaN)\n',
    'const s = JSON.stringify(payload)\n',
  )
  assertRuleTriggers(
    'no-json-parse-unclosed-bracket-literal',
    'src/a.mts',
    "const v = JSON.parse('{')\n",
    'const v = JSON.parse(raw)\n',
  )
  assertRuleTriggers(
    'no-regexp-escape-non-string-literal',
    'src/a.mts',
    'const s = RegExp.escape(null)\n',
    'const s = RegExp.escape(needle)\n',
  )
  assertRuleTriggers(
    'no-error-iserror-new-error',
    'src/a.mts',
    "const ok = Error.isError(new Error('x'))\n",
    'const ok = Error.isError(err)\n',
  )
  assertRuleTriggers(
    'no-if-zero-literal-branch',
    'src/a.mts',
    'if (0) { run() }\n',
    'if (count > 0) { run() }\n',
  )
  assertRuleTriggers(
    'no-if-empty-string-literal-branch',
    'src/a.mts',
    "if ('') { run() }\n",
    'if (raw.length > 0) { run() }\n',
  )
  assertRuleTriggers(
    'no-if-null-undefined-literal-branch',
    'src/a.mts',
    'if (null) { run() }\n',
    'if (val !== null) { run() }\n',
  )
  assertRuleTriggers(
    'no-while-zero-literal-loop',
    'src/a.mts',
    'while (0) { run() }\n',
    'while (remaining > 0) { run() }\n',
  )
  assertRuleTriggers(
    'no-while-null-undefined-loop',
    'src/a.mts',
    'while (undefined) { run() }\n',
    'while (node !== undefined) { run() }\n',
  )
  assertRuleTriggers(
    'no-throw-bigint-literal',
    'src/a.mts',
    'throw 1n\n',
    "throw new Error('boom')\n",
  )
  assertRuleTriggers(
    'no-unused-new-headers-statement',
    'src/a.mts',
    'new Headers()\n',
    'const h = new Headers()\n',
  )
  assertRuleTriggers(
    'no-unused-new-urlsearchparams-stmt',
    'src/a.mts',
    'new URLSearchParams()\n',
    'const q = new URLSearchParams()\n',
  )
  assertRuleTriggers(
    'no-unused-new-formdata-statement',
    'src/a.mts',
    'new FormData()\n',
    'const fd = new FormData()\n',
  )
  assertRuleTriggers(
    'no-unused-new-textencoder-statement',
    'src/a.mts',
    'new TextEncoder()\n',
    'const enc = new TextEncoder()\n',
  )
  assertRuleTriggers(
    'no-unused-new-textdecoder-statement',
    'src/a.mts',
    'new TextDecoder()\n',
    'const dec = new TextDecoder()\n',
  )
  assertRuleTriggers(
    'no-export-default-nan',
    'src/a.mts',
    'export default NaN\n',
    'export const value = 0\n',
  )
})
