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

test('Pass 47 (Loops 921–940) Node 26 URL/TextDecoder/Buffer/FS/Process/Util/Crypto/Path rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-url-createobjecturl-non-blob',
    'src/a.mts',
    'const u = URL.createObjectURL(null)\n',
    'const u = URL.createObjectURL(blob)\n',
  )
  assertRuleTriggers(
    'no-url-revokeobjecturl-empty',
    'src/a.mts',
    "URL.revokeObjectURL('')\n",
    'URL.revokeObjectURL(url)\n',
  )
  assertRuleTriggers(
    'no-text-decoder-decode-empty-u8',
    'src/a.mts',
    'const s = decoder.decode(new Uint8Array(0))\n',
    'const s = decoder.decode(chunk)\n',
  )
  assertRuleTriggers(
    'no-buffer-tojson-empty-alloc',
    'src/a.mts',
    'const j = Buffer.alloc(0).toJSON()\n',
    'const j = buf.toJSON()\n',
  )
  assertRuleTriggers(
    'no-buffer-from-empty-u8',
    'src/a.mts',
    'const b = Buffer.from(new Uint8Array(0))\n',
    'const b = Buffer.alloc(0)\n',
  )
  assertRuleTriggers(
    'no-buffer-from-empty-arraybuffer',
    'src/a.mts',
    'const b = Buffer.from(new ArrayBuffer(0))\n',
    'const b = Buffer.alloc(0)\n',
  )
  assertRuleTriggers(
    'no-fs-lchmod-empty-path',
    'src/a.mts',
    "lchmodSync('', 0o644)\n",
    'lchmodSync(target, 0o644)\n',
  )
  assertRuleTriggers(
    'no-fs-lchown-empty-path',
    'src/a.mts',
    "lchownSync('', 0, 0)\n",
    'lchownSync(target, 0, 0)\n',
  )
  assertRuleTriggers(
    'no-fs-lutimes-empty-path',
    'src/a.mts',
    "lutimesSync('', 0, 0)\n",
    'lutimesSync(target, 0, 0)\n',
  )
  assertRuleTriggers(
    'no-fs-symlink-empty-target',
    'src/a.mts',
    "symlinkSync('', dest)\n",
    'symlinkSync(src, dest)\n',
  )
  assertRuleTriggers(
    'no-fs-realpath-native-empty',
    'src/a.mts',
    "const p = realpathSync.native('')\n",
    'const p = realpathSync.native(target)\n',
  )
  assertRuleTriggers(
    'no-fs-ftruncate-negative-len',
    'src/a.mts',
    'ftruncateSync(fd, -1)\n',
    'ftruncateSync(fd, 0)\n',
  )
  assertRuleTriggers(
    'no-process-kill-nan-pid',
    'src/a.mts',
    'process.kill(NaN)\n',
    'process.kill(pid)\n',
  )
  assertRuleTriggers(
    'no-process-dlopen-empty-path',
    'src/a.mts',
    "process.dlopen(mod, '')\n",
    'process.dlopen(mod, addonPath)\n',
  )
  assertRuleTriggers(
    'no-util-format-empty-call',
    'src/a.mts',
    'const s = util.format()\n',
    "const s = util.format('%s', name)\n",
  )
  assertRuleTriggers(
    'no-util-inspect-empty-call',
    'src/a.mts',
    'const s = util.inspect()\n',
    'const s = util.inspect(val)\n',
  )
  assertRuleTriggers(
    'no-crypto-randomuuid-invalid-arg',
    'src/a.mts',
    "const id = randomUUID('v4')\n",
    'const id = randomUUID({ disableEntropyCache: true })\n',
  )
  assertRuleTriggers(
    'no-crypto-getrandomvalues-empty-ta',
    'src/a.mts',
    'crypto.getRandomValues(new Uint8Array(0))\n',
    'crypto.getRandomValues(new Uint8Array(16))\n',
  )
  assertRuleTriggers(
    'no-path-tonamespacedpath-empty',
    'src/a.mts',
    "const p = path.toNamespacedPath('')\n",
    'const p = path.toNamespacedPath(filePath)\n',
  )
  assertRuleTriggers(
    'no-path-normalize-empty-string',
    'src/a.mts',
    "const p = path.normalize('')\n",
    'const p = path.normalize(filePath)\n',
  )
})

test('Pass 48 (Loops 941–960) SaaS/AI/cloud secrets, IPv6/Alibaba IMDS SSRF, and telnet rules trigger accurately', () => {
  const hex8 = '01234567'
  const hex4 = '89ab'
  const hex12 = 'cdef01234567'
  const uuid = `${hex8}-${hex4}-${hex4}-${hex4}-${hex12}`

  assertRuleTriggers(
    'no-hardcoded-elevenlabs-api-key',
    'src/a.mts',
    `const k = '${'sk'}_${'a'.repeat(48)}'\n`,
    'const k = process.env.ELEVENLABS_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-voyage-api-key',
    'src/a.mts',
    `const k = '${'pa'}-${'A'.repeat(34)}'\n`,
    'const k = process.env.VOYAGE_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-wandb-api-key',
    'src/a.mts',
    `const k = '${'wandb'}_v1_${'A'.repeat(32)}'\n`,
    'const k = process.env.WANDB_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-atlassian-api-token',
    'src/a.mts',
    `const k = '${'ATATT'}3xFfGF0${'A'.repeat(42)}'\n`,
    'const k = process.env.ATLASSIAN_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-bitbucket-app-token',
    'src/a.mts',
    `const k = '${'ATBB'}${'A'.repeat(32)}'\n`,
    'const k = process.env.BITBUCKET_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-asana-pat',
    'src/a.mts',
    `const k = '2/${'1'.repeat(16)}/${'2'.repeat(16)}:${'a'.repeat(32)}'\n`,
    'const k = process.env.ASANA_PAT\n',
  )
  assertRuleTriggers(
    'no-hardcoded-airtable-pat',
    'src/a.mts',
    `const k = '${'pat'}${'A'.repeat(14)}.${'a'.repeat(64)}'\n`,
    'const k = process.env.AIRTABLE_PAT\n',
  )
  assertRuleTriggers(
    'no-hardcoded-postman-api-key',
    'src/a.mts',
    `const k = '${'PMAK'}-${'a'.repeat(24)}-${'b'.repeat(34)}'\n`,
    'const k = process.env.POSTMAN_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-hubspot-pat',
    'src/a.mts',
    `const k = '${'pat'}-na1-${uuid}'\n`,
    'const k = process.env.HUBSPOT_PAT\n',
  )
  assertRuleTriggers(
    'no-hardcoded-intercom-token',
    'src/a.mts',
    `const k = '${'dG9r'}:${'a'.repeat(40)}'\n`,
    'const k = process.env.INTERCOM_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-clickup-token',
    'src/a.mts',
    `const k = '${'pk'}_1234567_${'A'.repeat(32)}'\n`,
    'const k = process.env.CLICKUP_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-launchdarkly-sdk-key',
    'src/a.mts',
    `const k = '${'sdk'}-${uuid}'\n`,
    'const k = process.env.LD_SDK_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-dropbox-access-token',
    'src/a.mts',
    `const k = '${'sl'}.${'A'.repeat(84)}'\n`,
    'const k = process.env.DROPBOX_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-typeform-pat',
    'src/a.mts',
    `const k = '${'tfp'}_${'A'.repeat(42)}'\n`,
    'const k = process.env.TYPEFORM_PAT\n',
  )
  assertRuleTriggers(
    'no-hardcoded-mapbox-secret-token',
    'src/a.mts',
    `const k = '${'sk'}.eyJ${'A'.repeat(42)}'\n`,
    'const k = process.env.MAPBOX_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-plaid-prod-token',
    'src/a.mts',
    `const k = '${'access'}-production-${uuid}'\n`,
    'const k = process.env.PLAID_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-aws-bedrock-api-key',
    'src/a.mts',
    `const k = '${'ABSK'}${'A'.repeat(36)}'\n`,
    'const k = process.env.AWS_BEDROCK_KEY\n',
  )
  assertRuleTriggers(
    'no-aws-imds-ipv6-endpoint',
    'src/a.mts',
    "const u = 'http://[fd00:ec2::254]/latest/meta-data/'\n",
    'const u = process.env.METADATA_URL\n',
  )
  assertRuleTriggers(
    'no-alibaba-metadata-http-endpoint',
    'src/a.mts',
    "const u = 'http://100.100.100.200/latest/meta-data/'\n",
    'const u = process.env.METADATA_URL\n',
  )
  assertRuleTriggers(
    'no-plaintext-telnet-url',
    'src/a.mts',
    "const u = 'telnet://host.example.com'\n",
    "const u = 'https://host.example.com'\n",
  )
})

test('Pass 49 (Loops 961–980) empty-collection spread/copy, Math/Number folding, and String.raw rules trigger accurately', () => {
  assertRuleTriggers(
    'no-array-from-empty-set',
    'src/a.mts',
    'const a = Array.from(new Set())\n',
    'const a = Array.from(items)\n',
  )
  assertRuleTriggers(
    'no-array-from-empty-map',
    'src/a.mts',
    'const a = Array.from(new Map())\n',
    'const a = Array.from(entries)\n',
  )
  assertRuleTriggers(
    'no-spread-empty-array-literal',
    'src/a.mts',
    'const a = [...[]]\n',
    'const a = [...items]\n',
  )
  assertRuleTriggers(
    'no-spread-empty-object-literal',
    'src/a.mts',
    'const o = { ...{} }\n',
    'const o = { ...base }\n',
  )
  assertRuleTriggers(
    'no-object-fromentries-empty-map',
    'src/a.mts',
    'const o = Object.fromEntries(new Map())\n',
    'const o = Object.fromEntries(map)\n',
  )
  assertRuleTriggers(
    'no-new-set-from-empty-set',
    'src/a.mts',
    'const s = new Set(new Set())\n',
    'const s = new Set(existing)\n',
  )
  assertRuleTriggers(
    'no-new-map-from-empty-map',
    'src/a.mts',
    'const m = new Map(new Map())\n',
    'const m = new Map(existing)\n',
  )
  assertRuleTriggers(
    'no-math-abs-positive-literal',
    'src/a.mts',
    'const n = Math.abs(42)\n',
    'const n = Math.abs(delta)\n',
  )
  assertRuleTriggers(
    'no-math-log-e-literal',
    'src/a.mts',
    'const n = Math.log(Math.E)\n',
    'const n = Math.log(val)\n',
  )
  assertRuleTriggers(
    'no-math-hypot-zero-zero',
    'src/a.mts',
    'const n = Math.hypot(0, 0)\n',
    'const n = Math.hypot(dx, dy)\n',
  )
  assertRuleTriggers(
    'no-math-atan2-zero-zero',
    'src/a.mts',
    'const n = Math.atan2(0, 0)\n',
    'const n = Math.atan2(dy, dx)\n',
  )
  assertRuleTriggers(
    'no-math-imul-one-arg',
    'src/a.mts',
    'const n = Math.imul(val, 1)\n',
    'const n = Math.imul(a, b)\n',
  )
  assertRuleTriggers(
    'no-math-log1p-neg-one',
    'src/a.mts',
    'const n = Math.log1p(-1)\n',
    'const n = Math.log1p(rate)\n',
  )
  assertRuleTriggers(
    'no-math-log-zero-literal',
    'src/a.mts',
    'const n = Math.log2(0)\n',
    'const n = Math.log2(size)\n',
  )
  assertRuleTriggers(
    'no-number-isinteger-number-nan',
    'src/a.mts',
    'const ok = Number.isInteger(Number.NaN)\n',
    'const ok = Number.isInteger(val)\n',
  )
  assertRuleTriggers(
    'no-number-isfinite-number-infinity',
    'src/a.mts',
    'const ok = Number.isFinite(Number.POSITIVE_INFINITY)\n',
    'const ok = Number.isFinite(val)\n',
  )
  assertRuleTriggers(
    'no-string-raw-empty-raw-array',
    'src/a.mts',
    'const s = String.raw({ raw: [] })\n',
    'const s = String.raw({ raw: parts }, v)\n',
  )
  assertRuleTriggers(
    'no-string-match-empty-receiver',
    'src/a.mts',
    "const m = ''.match(/a/u)\n",
    'const m = text.match(/a/u)\n',
  )
  assertRuleTriggers(
    'no-string-search-empty-receiver',
    'src/a.mts',
    "const i = ''.search(/a/u)\n",
    'const i = text.search(/a/u)\n',
  )
  assertRuleTriggers(
    'no-string-tolocalecase-empty-receiver',
    'src/a.mts',
    "const s = ''.toLocaleLowerCase()\n",
    'const s = text.toLocaleLowerCase()\n',
  )
})

test('Pass 50 (Loops 981–1,000) TS empty-object/unknown utility degeneracy, BigInt self-cmp, and primitive `in` rules trigger accurately', () => {
  assertRuleTriggers(
    'no-ts-omit-empty-object',
    'src/a.mts',
    "type T = Omit<{}, 'a'>\n",
    "type T = Omit<Config, 'a'>\n",
  )
  assertRuleTriggers(
    'no-ts-pick-empty-object',
    'src/a.mts',
    "type T = Pick<{}, 'a'>\n",
    "type T = Pick<Config, 'a'>\n",
  )
  assertRuleTriggers(
    'no-ts-nonnullable-empty-object',
    'src/a.mts',
    'type T = NonNullable<{}>\n',
    'type T = NonNullable<MaybeVal>\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-empty-object',
    'src/a.mts',
    'type T = Awaited<{}>\n',
    'type T = Awaited<Promise<Config>>\n',
  )
  assertRuleTriggers(
    'no-ts-noinfer-empty-object',
    'src/a.mts',
    'type T = NoInfer<{}>\n',
    'type T = NoInfer<TVal>\n',
  )
  assertRuleTriggers(
    'no-ts-return-type-unknown',
    'src/a.mts',
    'type T = ReturnType<unknown>\n',
    'type T = ReturnType<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-parameters-unknown',
    'src/a.mts',
    'type T = Parameters<unknown>\n',
    'type T = Parameters<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-constructor-parameters-unknown',
    'src/a.mts',
    'type T = ConstructorParameters<unknown>\n',
    'type T = ConstructorParameters<typeof MyClass>\n',
  )
  assertRuleTriggers(
    'no-ts-instance-type-unknown',
    'src/a.mts',
    'type T = InstanceType<unknown>\n',
    'type T = InstanceType<typeof MyClass>\n',
  )
  assertRuleTriggers(
    'no-ts-this-parameter-type-unknown',
    'src/a.mts',
    'type T = ThisParameterType<unknown>\n',
    'type T = ThisParameterType<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-omit-this-parameter-unknown',
    'src/a.mts',
    'type T = OmitThisParameter<unknown>\n',
    'type T = OmitThisParameter<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-uppercase-unknown',
    'src/a.mts',
    'type T = Uppercase<unknown>\n',
    'type T = Uppercase<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-lowercase-unknown',
    'src/a.mts',
    'type T = Lowercase<unknown>\n',
    'type T = Lowercase<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-capitalize-unknown',
    'src/a.mts',
    'type T = Capitalize<unknown>\n',
    'type T = Capitalize<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-uncapitalize-unknown',
    'src/a.mts',
    'type T = Uncapitalize<unknown>\n',
    'type T = Uncapitalize<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-unknown',
    'src/a.mts',
    'type T = Awaited<unknown>\n',
    'type T = Awaited<Result>\n',
  )
  assertRuleTriggers(
    'no-ts-readonlyarray-of-void',
    'src/a.mts',
    'type T = ReadonlyArray<void>\n',
    'type T = ReadonlyArray<string>\n',
  )
  assertRuleTriggers(
    'no-const-bigint-self-equality',
    'src/a.mts',
    'const ok = 0n === 0n\n',
    'const ok = count === 0n\n',
  )
  assertRuleTriggers(
    'no-const-bigint-lt-gt-self',
    'src/a.mts',
    'const ok = 1n < 1n\n',
    'const ok = count < 1n\n',
  )
  assertRuleTriggers(
    'no-in-operator-primitive-rhs',
    'src/a.mts',
    "const ok = 'k' in null\n",
    "const ok = 'k' in record\n",
  )
})

test('Pass 51 (Loops 1,001–1,020) ES2025 Iterator/Set self-algebra/fromAsync/groupBy & discarded Web Stream rules trigger accurately', () => {
  assertRuleTriggers(
    'no-iterator-from-empty-string',
    'src/a.mts',
    "const it = Iterator.from('')\n",
    'const it = Iterator.from(text)\n',
  )
  assertRuleTriggers(
    'no-iterator-from-empty-set',
    'src/a.mts',
    'const it = Iterator.from(new Set())\n',
    'const it = Iterator.from(items)\n',
  )
  assertRuleTriggers(
    'no-iterator-from-empty-map',
    'src/a.mts',
    'const it = Iterator.from(new Map())\n',
    'const it = Iterator.from(entries)\n',
  )
  assertRuleTriggers(
    'no-set-issubsetof-self-ident',
    'src/a.mts',
    'const ok = seen.isSubsetOf(seen)\n',
    'const ok = seen.isSubsetOf(allowed)\n',
  )
  assertRuleTriggers(
    'no-set-issupersetof-self-ident',
    'src/a.mts',
    'const ok = seen.isSupersetOf(seen)\n',
    'const ok = seen.isSupersetOf(required)\n',
  )
  assertRuleTriggers(
    'no-set-difference-self-ident',
    'src/a.mts',
    'const d = seen.difference(seen)\n',
    'const d = seen.difference(excluded)\n',
  )
  assertRuleTriggers(
    'no-set-union-intersection-self-ident',
    'src/a.mts',
    'const u = seen.union(seen)\n',
    'const u = seen.union(extra)\n',
  )
  assertRuleTriggers(
    'no-set-isdisjointfrom-self-ident',
    'src/a.mts',
    'const ok = seen.isDisjointFrom(seen)\n',
    'const ok = seen.isDisjointFrom(other)\n',
  )
  assertRuleTriggers(
    'no-array-from-async-empty-set',
    'src/a.mts',
    'const a = await Array.fromAsync(new Set())\n',
    'const a = await Array.fromAsync(source)\n',
  )
  assertRuleTriggers(
    'no-array-from-async-empty-map',
    'src/a.mts',
    'const a = await Array.fromAsync(new Map())\n',
    'const a = await Array.fromAsync(source)\n',
  )
  assertRuleTriggers(
    'no-object-groupby-empty-string',
    'src/a.mts',
    "const g = Object.groupBy('', keyFn)\n",
    'const g = Object.groupBy(items, keyFn)\n',
  )
  assertRuleTriggers(
    'no-map-groupby-empty-string',
    'src/a.mts',
    "const g = Map.groupBy('', keyFn)\n",
    'const g = Map.groupBy(items, keyFn)\n',
  )
  assertRuleTriggers(
    'no-object-groupby-empty-set',
    'src/a.mts',
    'const g = Object.groupBy(new Set(), keyFn)\n',
    'const g = Object.groupBy(items, keyFn)\n',
  )
  assertRuleTriggers(
    'no-map-groupby-empty-set',
    'src/a.mts',
    'const g = Map.groupBy(new Set(), keyFn)\n',
    'const g = Map.groupBy(items, keyFn)\n',
  )
  assertRuleTriggers(
    'no-unused-new-blob-statement',
    'src/a.mts',
    'new Blob()\n',
    'const b = new Blob()\n',
  )
  assertRuleTriggers(
    'no-unused-new-readable-stream-stmt',
    'src/a.mts',
    'new ReadableStream()\n',
    'const s = new ReadableStream()\n',
  )
  assertRuleTriggers(
    'no-unused-new-writable-stream-stmt',
    'src/a.mts',
    'new WritableStream()\n',
    'const s = new WritableStream()\n',
  )
  assertRuleTriggers(
    'no-unused-new-transform-stream-stmt',
    'src/a.mts',
    'new TransformStream()\n',
    'const s = new TransformStream()\n',
  )
  assertRuleTriggers(
    'no-unused-new-event-target-stmt',
    'src/a.mts',
    'new EventTarget()\n',
    'const t = new EventTarget()\n',
  )
  assertRuleTriggers(
    'no-export-default-infinity',
    'src/a.mts',
    'export default Infinity\n',
    'export const MAX_WAIT = Infinity\n',
  )
})
