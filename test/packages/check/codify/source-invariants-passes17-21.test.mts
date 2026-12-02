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

test('Pass 17 (Loops 321–340) Web APIs, Timers, Workers, Intl & FS/Buffer/Path rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-url-searchparams-leading-qmark-literal',
    'src/a.mts',
    "const q = new URLSearchParams('?a=1')\n",
    "const q = new URLSearchParams('a=1')\n",
  )
  assertRuleTriggers(
    'no-new-url-empty-string',
    'src/a.mts',
    "const u = new URL('')\n",
    "const u = new URL('https://example.com')\n",
  )
  assertRuleTriggers(
    'no-text-decoder-empty-label',
    'src/a.mts',
    "const dec = new TextDecoder('')\n",
    "const dec = new TextDecoder('utf-8')\n",
  )
  assertRuleTriggers(
    'no-text-encoder-encode-empty',
    'src/a.mts',
    "const bytes = encoder.encode('')\n",
    'const bytes = new Uint8Array(0)\n',
  )
  assertRuleTriggers(
    'no-abort-signal-timeout-negative',
    'src/a.mts',
    'const sig = AbortSignal.timeout(-100)\n',
    'const sig = AbortSignal.timeout(5000)\n',
  )
  assertRuleTriggers(
    'no-abort-signal-any-empty',
    'src/a.mts',
    'const sig = AbortSignal.any([])\n',
    'const sig = AbortSignal.any([sigA, sigB])\n',
  )
  assertRuleTriggers(
    'no-structured-clone-primitive-literal',
    'src/a.mts',
    'const n = structuredClone(42)\n',
    'const copy = structuredClone(state)\n',
  )
  assertRuleTriggers(
    'no-performance-mark-empty-name',
    'src/a.mts',
    "performance.mark('')\n",
    "performance.mark('build-start')\n",
  )
  assertRuleTriggers(
    'no-timers-delay-negative',
    'src/a.mts',
    'await delay(-50)\n',
    'await delay(50)\n',
  )
  assertRuleTriggers(
    'no-settimeout-nan-delay',
    'src/a.mts',
    'setTimeout(onDone, NaN)\n',
    'setTimeout(onDone, 100)\n',
  )
  assertRuleTriggers(
    'no-worker-empty-filename',
    'src/a.mts',
    "const w = new Worker('')\n",
    "const w = new Worker(new URL('./worker.mts', import.meta.url))\n",
  )
  assertRuleTriggers(
    'no-intl-empty-locale',
    'src/a.mts',
    "const fmt = new Intl.NumberFormat('')\n",
    "const fmt = new Intl.NumberFormat('en-US')\n",
  )
  assertRuleTriggers(
    'no-fs-chmod-string-octal-arg',
    'src/a.mts',
    "chmodSync(target, '0600')\n",
    'chmodSync(target, 0o600)\n',
  )
  assertRuleTriggers(
    'no-fs-mkdir-string-octal-arg',
    'src/a.mts',
    "mkdirSync(dir, '755')\n",
    'mkdirSync(dir, 0o755)\n',
  )
  assertRuleTriggers(
    'no-fs-utimes-nan-time',
    'src/a.mts',
    'utimesSync(file, NaN, NaN)\n',
    'utimesSync(file, now, now)\n',
  )
  assertRuleTriggers(
    'no-buffer-alloc-negative-size',
    'src/a.mts',
    'const b = Buffer.alloc(-16)\n',
    'const b = Buffer.alloc(16)\n',
  )
  assertRuleTriggers(
    'no-buffer-subarray-same-bounds',
    'src/a.mts',
    'const view = buf.subarray(4, 4)\n',
    'const view = buf.subarray(4, 8)\n',
  )
  assertRuleTriggers(
    'no-path-relative-same-ident',
    'src/a.mts',
    'const rel = path.relative(dir, dir)\n',
    'const rel = path.relative(root, dir)\n',
  )
  assertRuleTriggers(
    'no-path-empty-literal-inspect',
    'src/a.mts',
    "const ext = path.extname('')\n",
    'const ext = path.extname(file)\n',
  )
  assertRuleTriggers(
    'no-legacy-process-hrtime',
    'src/a.mts',
    'const start = process.hrtime()\n',
    'const start = process.hrtime.bigint()\n',
  )
})

test('Pass 18 (Loops 341–360) Security, Secrets, SSRF & Prototype-Pollution rules trigger accurately', () => {
  assertRuleTriggers(
    'no-hardcoded-aws-access-key',
    'src/a.mts',
    "const key = 'AKIAIOSFODNN7EXAMPLE'\n",
    'const key = env.AWS_ACCESS_KEY_ID\n',
  )
  assertRuleTriggers(
    'no-hardcoded-github-token',
    'src/a.mts',
    "const tok = 'ghp_1234567890abcdefghij1234567890abcd'\n",
    'const tok = env.GITHUB_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-npm-token',
    'src/a.mts',
    "const tok = 'npm_1234567890abcdefghij1234567890abcd'\n",
    'const tok = env.NPM_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-slack-token',
    'src/a.mts',
    "const tok = 'xoxb-123456789012-123456789012-abcdefghij'\n",
    'const tok = env.SLACK_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-stripe-live-key',
    'src/a.mts',
    "const key = 'sk_live_1234567890abcdefghij'\n",
    'const key = env.STRIPE_SECRET_KEY\n',
  )
  assertRuleTriggers(
    'no-aws-imds-metadata-ip',
    'src/a.mts',
    "const endpoint = 'http://169.254.169.254/latest/meta-data/'\n",
    "const endpoint = 'https://api.example.com/health'\n",
  )
  assertRuleTriggers(
    'no-hardcoded-0000-bind-host',
    'src/a.mts',
    "server.listen({ host: '0.0.0.0', port: 8080 })\n",
    "server.listen({ host: '127.0.0.1', port: 8080 })\n",
  )
  assertRuleTriggers(
    'no-child-process-exec-interpolated',
    'src/a.mts',
    'execSync(`git checkout ${branch}`)\n',
    "execFileSync('git', ['checkout', branch])\n",
  )
  assertRuleTriggers(
    'no-npm-registry-http-cleartext',
    'src/a.mts',
    "const reg = 'http://registry.npmjs.org/vowen'\n",
    "const reg = 'https://registry.npmjs.org/vowen'\n",
  )
  assertRuleTriggers(
    'no-git-insecure-ssl-verify-false',
    'src/a.mts',
    "const env = { GIT_SSL_NO_VERIFY: '1' }\n",
    'const env = { GIT_TERMINAL_PROMPT: "0" }\n',
  )
  assertRuleTriggers(
    'no-curl-insecure-flag',
    'src/a.mts',
    "spawnSync('curl', ['--insecure', url])\n",
    "spawnSync('curl', ['--fail', url])\n",
  )
  assertRuleTriggers(
    'no-wget-no-check-certificate',
    'src/a.mts',
    "spawnSync('wget', ['--no-check-certificate', url])\n",
    "spawnSync('wget', [url])\n",
  )
  assertRuleTriggers(
    'no-chmod-world-writable-777',
    'src/a.mts',
    'chmodSync(target, 0o777)\n',
    'const masked = stat.mode & 0o777\nchmodSync(target, 0o600)\n',
  )
  assertRuleTriggers(
    'no-crypto-weak-hash-uppercase',
    'src/a.mts',
    "const h = createHash('SHA1').update(buf).digest('hex')\n",
    "const h = createHash('sha256').update(buf).digest('hex')\n",
  )
  assertRuleTriggers(
    'no-crypto-weak-dh-group',
    'src/a.mts',
    "const dh = getDiffieHellman('modp2')\n",
    "const dh = getDiffieHellman('modp14')\n",
  )
  assertRuleTriggers(
    'no-object-assign-prototype-target',
    'src/a.mts',
    'Object.assign(Widget.prototype, mixins)\n',
    'const widget = { ...defaults, ...mixins }\n',
  )
  assertRuleTriggers(
    'no-dynamic-bracket-proto-write',
    'src/a.mts',
    "target['__proto__'] = polluted\n",
    'const clean = { __proto__: null }\n',
  )
  assertRuleTriggers(
    'no-constructor-prototype-write',
    'src/a.mts',
    'const p = obj.constructor.prototype\n',
    'const p = Object.getPrototypeOf(obj)\n',
  )
  assertRuleTriggers(
    'no-unsafe-dangerously-set-innerhtml',
    'src/a.mts',
    'const props = { dangerouslySetInnerHTML: { __html: raw } }\n',
    'const props = { textContent: raw }\n',
  )
  assertRuleTriggers(
    'no-unsafe-iframe-srcdoc',
    'src/a.mts',
    'frame.srcdoc = html\n',
    'frame.textContent = text\n',
  )
})

test('Pass 19 (Loops 361–380) TypedArray, String, Number, Math, Array & RegExp rules trigger accurately', () => {
  assertRuleTriggers(
    'no-typed-array-negative-length',
    'src/a.mts',
    'const bytes = new Uint8Array(-4)\n',
    'const bytes = new Uint8Array(4)\n',
  )
  assertRuleTriggers(
    'no-array-buffer-negative-size',
    'src/a.mts',
    'const ab = new ArrayBuffer(-8)\n',
    'const ab = new ArrayBuffer(8)\n',
  )
  assertRuleTriggers(
    'no-dataview-negative-offset',
    'src/a.mts',
    'const dv = new DataView(buf, -4)\n',
    'const dv = new DataView(buf, 4)\n',
  )
  assertRuleTriggers(
    'no-typed-array-from-empty',
    'src/a.mts',
    'const empty = Uint8Array.from([])\n',
    'const empty = new Uint8Array(0)\n',
  )
  assertRuleTriggers(
    'no-string-from-charcode-empty',
    'src/a.mts',
    'const s = String.fromCharCode()\n',
    'const s = String.fromCharCode(65)\n',
  )
  assertRuleTriggers(
    'no-string-char-negative-index',
    'src/a.mts',
    'const c = text.charCodeAt(-1)\n',
    'const c = text.at(-1)\n',
  )
  assertRuleTriggers(
    'no-string-normalize-invalid-form',
    'src/a.mts',
    "const s = text.normalize('UTF8')\n",
    "const s = text.normalize('NFC')\n",
  )
  assertRuleTriggers(
    'no-string-pad-negative',
    'src/a.mts',
    "const s = text.padStart(-4, ' ')\n",
    "const s = text.padStart(4, ' ')\n",
  )
  assertRuleTriggers(
    'no-string-repeat-negative',
    'src/a.mts',
    "const s = '-'.repeat(-2)\n",
    "const s = '-'.repeat(2)\n",
  )
  assertRuleTriggers(
    'no-number-tostring-invalid-radix',
    'src/a.mts',
    'const s = n.toString(1)\n',
    'const s = n.toString(16)\n',
  )
  assertRuleTriggers(
    'no-parseint-invalid-radix',
    'src/a.mts',
    'const n = Number.parseInt(raw, 1)\n',
    'const n = Number.parseInt(raw, 10)\n',
  )
  assertRuleTriggers(
    'no-number-isinteger-literal',
    'src/a.mts',
    'const ok = Number.isInteger(42)\n',
    'const ok = Number.isInteger(value)\n',
  )
  assertRuleTriggers(
    'no-math-identity-infinity-bound',
    'src/a.mts',
    'const n = Math.max(-Infinity, score)\n',
    'const n = Math.max(0, score)\n',
  )
  assertRuleTriggers(
    'no-math-sign-double-call',
    'src/a.mts',
    'const s = Math.sign(Math.sign(delta))\n',
    'const s = Math.sign(delta)\n',
  )
  assertRuleTriggers(
    'no-math-imul-one-noop',
    'src/a.mts',
    'const n = Math.imul(1, count)\n',
    'const n = Math.imul(31, count)\n',
  )
  assertRuleTriggers(
    'no-array-flat-negative-depth',
    'src/a.mts',
    'const out = items.flat(-1)\n',
    'const out = items.flat(1)\n',
  )
  assertRuleTriggers(
    'no-array-tospliced-zero-noop',
    'src/a.mts',
    'const out = items.toSpliced(0, 0)\n',
    'const out = items.toSpliced(0, 1)\n',
  )
  assertRuleTriggers(
    'no-array-with-negative-zero',
    'src/a.mts',
    'const out = items.with(-0, next)\n',
    'const out = items.with(0, next)\n',
  )
  assertRuleTriggers(
    'no-string-split-undefined',
    'src/a.mts',
    'const parts = text.split(undefined)\n',
    "const parts = text.split(',')\n",
  )
  assertRuleTriggers(
    'no-new-regexp-duplicate-flags',
    'src/a.mts',
    "const re = new RegExp(pattern, 'gg')\n",
    "const re = new RegExp(pattern, 'gu')\n",
  )
})

test('Pass 20 & 21 (Loops 381–420) TypeScript Utility Types, Operators, Async/JSON/ESM & Tooling rules trigger accurately', () => {
  // Pass 20 (381–400)
  assertRuleTriggers(
    'no-ts-partial-of-partial',
    'src/a.mts',
    'type Opts = Partial<Partial<Config>>\n',
    'type Opts = Partial<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-required-of-required',
    'src/a.mts',
    'type Opts = Required<Required<Config>>\n',
    'type Opts = Required<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-of-readonly',
    'src/a.mts',
    'type Opts = Readonly<Readonly<Config>>\n',
    'type Opts = Readonly<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-nonnullable-of-nonnullable',
    'src/a.mts',
    'type Val = NonNullable<NonNullable<Raw>>\n',
    'type Val = NonNullable<Raw>\n',
  )
  assertRuleTriggers(
    'no-ts-promise-of-promise',
    'src/a.mts',
    'type Task = Promise<Promise<number>>\n',
    'type Task = Promise<number>\n',
  )
  assertRuleTriggers(
    'no-ts-record-never-key',
    'src/a.mts',
    'type Empty = Record<never, string>\n',
    'type Empty = Record<string, never>\n',
  )
  assertRuleTriggers(
    'no-ts-pick-never-key',
    'src/a.mts',
    'type Empty = Pick<Config, never>\n',
    "type Sub = Pick<Config, 'id'>\n",
  )
  assertRuleTriggers(
    'no-ts-omit-never-key',
    'src/a.mts',
    'type Same = Omit<Config, never>\n',
    "type Sub = Omit<Config, 'secret'>\n",
  )
  assertRuleTriggers(
    'no-ts-exclude-same-type',
    'src/a.mts',
    'type None = Exclude<Kind, Kind>\n',
    "type Rest = Exclude<Kind, 'legacy'>\n",
  )
  assertRuleTriggers(
    'no-ts-extract-same-type',
    'src/a.mts',
    'type Same = Extract<Kind, Kind>\n',
    "type Only = Extract<Kind, 'fast'>\n",
  )
  assertRuleTriggers(
    'no-ts-keyof-never',
    'src/a.mts',
    'type K = keyof never\n',
    'type K = PropertyKey\n',
  )
  assertRuleTriggers(
    'no-typeof-literal-primitive',
    'src/a.mts',
    'const t = typeof 42\n',
    'const t = typeof value\n',
  )
  assertRuleTriggers(
    'no-nullish-coalesce-non-null-literal',
    'src/a.mts',
    "const v = 'default' ?? fallback\n",
    'const v = maybe ?? fallback\n',
  )
  assertRuleTriggers(
    'no-logical-and-false-literal',
    'src/a.mts',
    'const out = false && compute()\n',
    'const out = ok === false && compute()\n',
  )
  assertRuleTriggers(
    'no-logical-or-true-literal',
    'src/a.mts',
    'const out = true || compute()\n',
    'const out = ok === true || compute()\n',
  )
  assertRuleTriggers(
    'no-bitwise-and-zero',
    'src/a.mts',
    'const n = flags & 0\n',
    'const n = flags & 0xff\n',
  )
  assertRuleTriggers(
    'no-modulo-by-zero',
    'src/a.mts',
    'const n = count % 0\n',
    'const n = count % 10\n',
  )
  assertRuleTriggers(
    'no-divide-by-zero-literal',
    'src/a.mts',
    'const n = total / 0\n',
    'const n = total / 10\n',
  )
  assertRuleTriggers(
    'no-unary-plus-boolean-literal',
    'src/a.mts',
    'const n = +true\n',
    'const n = 1\n',
  )
  assertRuleTriggers(
    'no-negated-boolean-literal',
    'src/a.mts',
    'const ok = !false\n',
    'const ok = true\n',
  )

  // Pass 21 (401–420)
  assertRuleTriggers(
    'no-promise-then-noop-callback',
    'src/a.mts',
    'const p = work().then(() => {})\n',
    'const p = work()\n',
  )
  assertRuleTriggers(
    'no-promise-resolve-nested',
    'src/a.mts',
    'const p = Promise.resolve(Promise.resolve(1))\n',
    'const p = Promise.resolve(1)\n',
  )
  assertRuleTriggers(
    'no-promise-then-empty-call',
    'src/a.mts',
    'const p = work().then()\n',
    'const p = work()\n',
  )
  assertRuleTriggers(
    'no-promise-catch-empty-call',
    'src/a.mts',
    'const p = work().catch()\n',
    'const p = work().catch(onError)\n',
  )
  assertRuleTriggers(
    'no-promise-finally-empty-fn',
    'src/a.mts',
    'const p = work().finally(() => {})\n',
    'const p = work().finally(cleanup)\n',
  )
  assertRuleTriggers(
    'no-void-async-iife-unhandled',
    'src/a.mts',
    'void (async () => { await run() })()\n',
    'await run()\n',
  )
  assertRuleTriggers(
    'no-new-aggregate-error-empty',
    'src/a.mts',
    "throw new AggregateError([], 'none')\n",
    "throw new AggregateError(errors, 'failed')\n",
  )
  assertRuleTriggers(
    'no-error-cause-explicit-undefined',
    'src/a.mts',
    "throw new Error('fail', { cause: undefined })\n",
    "throw new Error('fail')\n",
  )
  assertRuleTriggers(
    'no-json-stringify-negative-space',
    'src/a.mts',
    'const s = JSON.stringify(obj, null, -2)\n',
    'const s = JSON.stringify(obj, null, 2)\n',
  )
  assertRuleTriggers(
    'no-json-stringify-bigint-literal',
    'src/a.mts',
    'const s = JSON.stringify(42n)\n',
    'const s = JSON.stringify(String(42n))\n',
  )
  assertRuleTriggers(
    'no-import-meta-url-concat-slash',
    'src/a.mts',
    "const u = import.meta.url + '/data.json'\n",
    "const u = new URL('./data.json', import.meta.url)\n",
  )
  assertRuleTriggers(
    'no-import-attributes-assert-keyword',
    'src/a.mts',
    "import pkg from './package.json' assert { type: 'json' }\n",
    "import pkg from './package.json' with { type: 'json' }\n",
  )
  assertRuleTriggers(
    'no-export-default-empty-anon-class',
    'src/a.mts',
    'export default class {}\n',
    'export class Service { run() {} }\n',
  )
  assertRuleTriggers(
    'no-console-time-log-stray',
    'src/a.mts',
    "console.timeLog('build')\n",
    'const ms = performance.now() - start\n',
  )
  assertRuleTriggers(
    'no-console-dirxml-stray',
    'src/a.mts',
    'console.dirxml(node)\n',
    'process.stdout.write(String(node))\n',
  )
  assertRuleTriggers(
    'no-console-log-empty-call',
    'src/a.mts',
    'console.log()\n',
    "process.stdout.write('\\n')\n",
  )
  assertRuleTriggers(
    'no-istanbul-ignore-comment',
    'src/a.mts',
    '/* istanbul ignore next */\nconst x = 1\n',
    'const x = 1\n',
  )
  assertRuleTriggers(
    'no-eslint-env-global-comment',
    'src/a.mts',
    '/* eslint-env node */\nconst x = 1\n',
    'const x = 1\n',
  )
  assertRuleTriggers(
    'no-flow-annotation-comment',
    'src/a.mts',
    '// @flow\nconst x = 1\n',
    'const x: number = 1\n',
  )
  assertRuleTriggers(
    'no-redundant-use-strict-in-esm',
    'src/a.mts',
    "'use strict'\nexport const x = 1\n",
    'export const x = 1\n',
  )
})
