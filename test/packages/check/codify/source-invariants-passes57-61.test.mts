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

test('Pass 57 (Loops 1,121–1,140) Node 26 Crypto/Buffer/URLSearchParams/Headers/Scheduler/DNS rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-crypto-createcipheriv-empty-algo',
    'src/a.mts',
    "const c = createCipheriv('', key, iv)\n",
    "const c = createCipheriv('aes-256-gcm', key, iv)\n",
  )
  assertRuleTriggers(
    'no-crypto-createhmac-empty-key',
    'src/a.mts',
    "const h = createHmac('sha256', '')\n",
    "const h = createHmac('sha256', secret)\n",
  )
  assertRuleTriggers(
    'no-crypto-createsign-empty-algo',
    'src/a.mts',
    "const s = createSign('')\n",
    "const s = createSign('sha256')\n",
  )
  assertRuleTriggers(
    'no-crypto-pbkdf2-zero-iterations',
    'src/a.mts',
    "const k = pbkdf2Sync(pw, salt, 0, 32, 'sha256')\n",
    "const k = pbkdf2Sync(pw, salt, 600000, 32, 'sha256')\n",
  )
  assertRuleTriggers(
    'no-crypto-pbkdf2-empty-digest',
    'src/a.mts',
    "const k = pbkdf2Sync(pw, salt, 600000, 32, '')\n",
    "const k = pbkdf2Sync(pw, salt, 600000, 32, 'sha256')\n",
  )
  assertRuleTriggers(
    'no-crypto-randombytes-negative-size',
    'src/a.mts',
    'const b = randomBytes(-1)\n',
    'const b = randomBytes(32)\n',
  )
  assertRuleTriggers(
    'no-crypto-createcipheriv-empty-key',
    'src/a.mts',
    "const c = createCipheriv('aes-256-gcm', '', iv)\n",
    "const c = createCipheriv('aes-256-gcm', key, iv)\n",
  )
  assertRuleTriggers(
    'no-crypto-randomfill-empty-buf',
    'src/a.mts',
    'randomFillSync(new Uint8Array(0))\n',
    'randomFillSync(buf)\n',
  )
  assertRuleTriggers(
    'no-crypto-scrypt-empty-salt',
    'src/a.mts',
    "const k = scryptSync(pw, '', 32)\n",
    'const k = scryptSync(pw, salt, 32)\n',
  )
  assertRuleTriggers(
    'no-crypto-pbkdf2-empty-salt',
    'src/a.mts',
    "const k = pbkdf2Sync(pw, '', 600000, 32, 'sha256')\n",
    "const k = pbkdf2Sync(pw, salt, 600000, 32, 'sha256')\n",
  )
  assertRuleTriggers(
    'no-crypto-hkdf-empty-algo',
    'src/a.mts',
    "const k = hkdfSync('', ikm, salt, info, 32)\n",
    "const k = hkdfSync('sha256', ikm, salt, info, 32)\n",
  )
  assertRuleTriggers(
    'no-crypto-generatekey-empty-type',
    'src/a.mts',
    "const k = generateKeySync('', { length: 256 })\n",
    "const k = generateKeySync('aes', { length: 256 })\n",
  )
  assertRuleTriggers(
    'no-buffer-alloc-zero-equals-empty',
    'src/a.mts',
    'const eq = Buffer.alloc(0).equals(Buffer.alloc(0))\n',
    'const eq = a.equals(b)\n',
  )
  assertRuleTriggers(
    'no-buffer-compare-empty-empty',
    'src/a.mts',
    'const d = Buffer.compare(Buffer.alloc(0), Buffer.alloc(0))\n',
    'const d = Buffer.compare(a, b)\n',
  )
  assertRuleTriggers(
    'no-buffer-concat-single-empty-alloc',
    'src/a.mts',
    'const b = Buffer.concat([Buffer.alloc(0)])\n',
    'const b = Buffer.concat(chunks)\n',
  )
  assertRuleTriggers(
    'no-array-from-empty-urlsearchparams',
    'src/a.mts',
    'const a = Array.from(new URLSearchParams())\n',
    'const a = Array.from(params)\n',
  )
  assertRuleTriggers(
    'no-array-from-empty-headers',
    'src/a.mts',
    'const a = Array.from(new Headers())\n',
    'const a = Array.from(headers)\n',
  )
  assertRuleTriggers(
    'no-scheduler-wait-negative-delay',
    'src/a.mts',
    'await scheduler.wait(-1)\n',
    'await scheduler.wait(50)\n',
  )
  assertRuleTriggers(
    'no-crypto-timing-safe-equal-empty',
    'src/a.mts',
    'const eq = timingSafeEqual(Buffer.alloc(0), sig)\n',
    'const eq = timingSafeEqual(expected, sig)\n',
  )
  assertRuleTriggers(
    'no-dns-setservers-empty-entry',
    'src/a.mts',
    "dns.setServers([''])\n",
    "dns.setServers(['1.1.1.1'])\n",
  )
})

test('Pass 58 (Loops 1,141–1,160) cloud/DevOps/AI secrets, AWS ECS IMDS, Docker TCP 2375, and dict/rsh rules trigger accurately', () => {
  const hex8 = '01234567'
  const hex4 = '89ab'
  const hex12 = 'cdef01234567'
  const uuid = `${hex8}-${hex4}-${hex4}-${hex4}-${hex12}`

  assertRuleTriggers(
    'no-hardcoded-fastmail-api-token',
    'src/a.mts',
    `const k = '${'fmu1'}-${'a'.repeat(8)}-${'b'.repeat(32)}-0-${'c'.repeat(32)}'\n`,
    'const k = process.env.FASTMAIL_API_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-gitlab-feed-trigger-token',
    'src/a.mts',
    `const k = '${'glptt'}-${'a'.repeat(40)}'\n`,
    'const k = process.env.GITLAB_TRIGGER_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-jfrog-api-key',
    'src/a.mts',
    `const k = '${'AKCp'}${'A'.repeat(69)}'\n`,
    'const k = process.env.JFROG_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-jfrog-identity-token',
    'src/a.mts',
    `const k = '${'cmVmdGtuOjAx'}:${'A'.repeat(56)}'\n`,
    'const k = process.env.JFROG_ACCESS_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-terraform-cloud-token',
    'src/a.mts',
    `const k = '${'A'.repeat(14)}.${'atlasv1'}.${'B'.repeat(64)}'\n`,
    'const k = process.env.TFE_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-harness-pat',
    'src/a.mts',
    `const k = '${'pat'}.${'A'.repeat(22)}.${'a'.repeat(24)}.${'B'.repeat(20)}'\n`,
    'const k = process.env.HARNESS_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-infisical-service-token',
    'src/a.mts',
    `const k = '${'st'}.${'a'.repeat(24)}.${'b'.repeat(32)}.${'c'.repeat(32)}'\n`,
    'const k = process.env.INFISICAL_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-databricks-oauth-secret',
    'src/a.mts',
    `const k = '${'dose'}${'a'.repeat(32)}'\n`,
    'const k = process.env.DATABRICKS_CLIENT_SECRET\n',
  )
  assertRuleTriggers(
    'no-hardcoded-telegram-bot-token',
    'src/a.mts',
    `const k = '${'123456789'}:AA${'A'.repeat(33)}'\n`,
    'const k = process.env.TELEGRAM_BOT_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-cloudflare-origin-ca-key',
    'src/a.mts',
    `const k = '${'v1.0'}-${'a'.repeat(24)}-${'b'.repeat(110)}'\n`,
    'const k = process.env.CF_ORIGIN_CA_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-easypost-api-key',
    'src/a.mts',
    `const k = '${'EZAK'}${'A'.repeat(54)}'\n`,
    'const k = process.env.EASYPOST_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-duffel-live-token',
    'src/a.mts',
    `const k = '${'duffel'}_live_${'A'.repeat(42)}'\n`,
    'const k = process.env.DUFFEL_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-calcom-live-api-key',
    'src/a.mts',
    `const k = '${'cal'}_live_${'a'.repeat(32)}'\n`,
    'const k = process.env.CAL_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-together-ai-api-key',
    'src/a.mts',
    `const k = '${'tgp'}_v1_${'A'.repeat(42)}'\n`,
    'const k = process.env.TOGETHER_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-jina-ai-api-key',
    'src/a.mts',
    `const k = '${'jina'}_${'a'.repeat(32)}${'B'.repeat(16)}'\n`,
    'const k = process.env.JINA_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-browserbase-live-key',
    'src/a.mts',
    `const k = '${'bb'}_live_${'A'.repeat(28)}'\n`,
    'const k = process.env.BROWSERBASE_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-stytch-live-secret',
    'src/a.mts',
    `const k = '${'secret'}-live-${uuid}'\n`,
    'const k = process.env.STYTCH_SECRET\n',
  )
  assertRuleTriggers(
    'no-aws-ecs-metadata-http-endpoint',
    'src/a.mts',
    "const u = 'http://169.254.170.2/v2/credentials'\n",
    'const u = process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI\n',
  )
  assertRuleTriggers(
    'no-unencrypted-docker-tcp-socket',
    'src/a.mts',
    "const host = 'tcp://0.0.0.0:2375'\n",
    "const host = 'unix:///var/run/docker.sock'\n",
  )
  assertRuleTriggers(
    'no-ssrf-dict-or-rsh-url',
    'src/a.mts',
    "const u = 'dict://internal:11211/stat'\n",
    "const u = 'https://api.example.com'\n",
  )
})

test('Pass 59 (Loops 1,161–1,180) empty Uint8Array/String/Set/Map/Number constant folds trigger accurately', () => {
  assertRuleTriggers(
    'no-uint8array-empty-every-some',
    'src/a.mts',
    'const ok = new Uint8Array(0).every(Boolean)\n',
    'const ok = buf.every(Boolean)\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-slice',
    'src/a.mts',
    'const b = new Uint8Array(0).slice()\n',
    'const b = buf.slice(0, 4)\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-join',
    'src/a.mts',
    'const s = new Uint8Array(0).join()\n',
    'const s = buf.join()\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-tostring',
    'src/a.mts',
    'const s = new Uint8Array(0).toString()\n',
    'const s = buf.toString()\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-length',
    'src/a.mts',
    'const n = new Uint8Array(0).length\n',
    'const n = buf.length\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-byteoffset',
    'src/a.mts',
    'const n = new Uint8Array(0).byteOffset\n',
    'const n = buf.byteOffset\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-find',
    'src/a.mts',
    'const v = new Uint8Array(0).find(Boolean)\n',
    'const v = buf.find(Boolean)\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-filter-map',
    'src/a.mts',
    'const b = new Uint8Array(0).map(x => x + 1)\n',
    'const b = buf.map(x => x + 1)\n',
  )
  assertRuleTriggers(
    'no-string-empty-charcodeat',
    'src/a.mts',
    "const n = ''.charCodeAt(0)\n",
    'const n = text.charCodeAt(0)\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-search',
    'src/a.mts',
    'const i = new Uint8Array(0).indexOf(1)\n',
    'const i = buf.indexOf(1)\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-reorder',
    'src/a.mts',
    'const b = new Uint8Array(0).toReversed()\n',
    'const b = buf.toReversed()\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-fill',
    'src/a.mts',
    'const b = new Uint8Array(0).fill(0)\n',
    'const b = new Uint8Array(16).fill(0)\n',
  )
  assertRuleTriggers(
    'no-string-empty-localecompare-self',
    'src/a.mts',
    "const n = ''.localeCompare('')\n",
    'const n = a.localeCompare(b)\n',
  )
  assertRuleTriggers(
    'no-string-empty-iswellformed',
    'src/a.mts',
    "const ok = ''.isWellFormed()\n",
    'const ok = text.isWellFormed()\n',
  )
  assertRuleTriggers(
    'no-string-empty-towellformed',
    'src/a.mts',
    "const s = ''.toWellFormed()\n",
    'const s = text.toWellFormed()\n',
  )
  assertRuleTriggers(
    'no-new-map-from-empty-set',
    'src/a.mts',
    'const m = new Map(new Set())\n',
    'const m = new Map(entries)\n',
  )
  assertRuleTriggers(
    'no-array-from-empty-u8',
    'src/a.mts',
    'const a = Array.from(new Uint8Array(0))\n',
    'const a = Array.from(bytes)\n',
  )
  assertRuleTriggers(
    'no-new-set-from-empty-map',
    'src/a.mts',
    'const s = new Set(new Map())\n',
    'const s = new Set(entries)\n',
  )
  assertRuleTriggers(
    'no-new-set-from-empty-u8',
    'src/a.mts',
    'const s = new Set(new Uint8Array(0))\n',
    'const s = new Set(bytes)\n',
  )
  assertRuleTriggers(
    'no-number-isinteger-number-infinity',
    'src/a.mts',
    'const ok = Number.isInteger(Number.POSITIVE_INFINITY)\n',
    'const ok = Number.isInteger(val)\n',
  )
})

test('Pass 60 (Loops 1,181–1,200) TypeScript primitive-constraint & empty-tuple utility rules trigger accurately', () => {
  assertRuleTriggers(
    'no-ts-this-parameter-type-prim',
    'src/a.mts',
    'type T = ThisParameterType<string>\n',
    'type T = ThisParameterType<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-omit-this-parameter-prim',
    'src/a.mts',
    'type T = OmitThisParameter<number>\n',
    'type T = OmitThisParameter<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-return-type-prim',
    'src/a.mts',
    'type T = ReturnType<string>\n',
    'type T = ReturnType<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-parameters-prim',
    'src/a.mts',
    'type T = Parameters<number>\n',
    'type T = Parameters<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-constructor-params-prim',
    'src/a.mts',
    'type T = ConstructorParameters<boolean>\n',
    'type T = ConstructorParameters<typeof MyClass>\n',
  )
  assertRuleTriggers(
    'no-ts-instance-type-prim',
    'src/a.mts',
    'type T = InstanceType<symbol>\n',
    'type T = InstanceType<typeof MyClass>\n',
  )
  assertRuleTriggers(
    'no-ts-uppercase-non-string-prim',
    'src/a.mts',
    'type T = Uppercase<number>\n',
    'type T = Uppercase<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-lowercase-non-string-prim',
    'src/a.mts',
    'type T = Lowercase<boolean>\n',
    'type T = Lowercase<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-capitalize-non-string-prim',
    'src/a.mts',
    'type T = Capitalize<symbol>\n',
    'type T = Capitalize<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-uncapitalize-non-string-prim',
    'src/a.mts',
    'type T = Uncapitalize<bigint>\n',
    'type T = Uncapitalize<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-record-boolean-or-bigint-key',
    'src/a.mts',
    'type T = Record<boolean, string>\n',
    'type T = Record<string, string>\n',
  )
  assertRuleTriggers(
    'no-ts-exclude-bigint-symbol-disjoint',
    'src/a.mts',
    'type T = Exclude<bigint, string>\n',
    "type T = Exclude<Status, 'idle'>\n",
  )
  assertRuleTriggers(
    'no-ts-extract-bigint-symbol-disjoint',
    'src/a.mts',
    'type T = Extract<symbol, number>\n',
    "type T = Extract<Status, 'ok'>\n",
  )
  assertRuleTriggers(
    'no-ts-nonnullable-empty-tuple',
    'src/a.mts',
    'type T = NonNullable<[]>\n',
    'type T = NonNullable<MaybeItems>\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-empty-tuple',
    'src/a.mts',
    'type T = Awaited<[]>\n',
    'type T = Awaited<Promise<Items>>\n',
  )
  assertRuleTriggers(
    'no-ts-omit-pick-empty-tuple',
    'src/a.mts',
    "type T = Omit<[], 'length'>\n",
    "type T = Omit<Config, 'id'>\n",
  )
  assertRuleTriggers(
    'no-ts-required-empty-tuple',
    'src/a.mts',
    'type T = Required<[]>\n',
    'type T = Required<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-partial-empty-tuple',
    'src/a.mts',
    'type T = Partial<[]>\n',
    'type T = Partial<Config>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-empty-tuple',
    'src/a.mts',
    'type T = Readonly<[]>\n',
    'type T = readonly []\n',
  )
  assertRuleTriggers(
    'no-ts-noinfer-empty-tuple',
    'src/a.mts',
    'type T = NoInfer<[]>\n',
    'type T = NoInfer<TItems>\n',
  )
})

test('Pass 61 (Loops 1,201–1,220) WeakSet/WeakMap/Object/Array/Iterator nullish TypeError guards & discarded Web statements trigger accurately', () => {
  assertRuleTriggers(
    'no-new-weakset-primitive-elem',
    'src/a.mts',
    'const ws = new WeakSet([null])\n',
    'const ws = new WeakSet([obj])\n',
  )
  assertRuleTriggers(
    'no-new-weakmap-primitive-key',
    'src/a.mts',
    'const wm = new WeakMap([[null, 1]])\n',
    'const wm = new WeakMap([[obj, 1]])\n',
  )
  assertRuleTriggers(
    'no-object-getownpropdesc-null-undef',
    'src/a.mts',
    "const d = Object.getOwnPropertyDescriptor(null, 'k')\n",
    "const d = Object.getOwnPropertyDescriptor(obj, 'k')\n",
  )
  assertRuleTriggers(
    'no-object-getownpropnames-null-undef',
    'src/a.mts',
    'const ns = Object.getOwnPropertyNames(null)\n',
    'const ns = Object.getOwnPropertyNames(obj)\n',
  )
  assertRuleTriggers(
    'no-object-getownpropsymbols-null-undef',
    'src/a.mts',
    'const syms = Object.getOwnPropertySymbols(undefined)\n',
    'const syms = Object.getOwnPropertySymbols(obj)\n',
  )
  assertRuleTriggers(
    'no-object-getownpropdescs-null-undef',
    'src/a.mts',
    'const ds = Object.getOwnPropertyDescriptors(null)\n',
    'const ds = Object.getOwnPropertyDescriptors(obj)\n',
  )
  assertRuleTriggers(
    'no-object-getprototypeof-null-undef',
    'src/a.mts',
    'const p = Object.getPrototypeOf(null)\n',
    'const p = Object.getPrototypeOf(obj)\n',
  )
  assertRuleTriggers(
    'no-object-hasown-null-undef',
    'src/a.mts',
    "const ok = Object.hasOwn(null, 'k')\n",
    "const ok = Object.hasOwn(obj, 'k')\n",
  )
  assertRuleTriggers(
    'no-object-keys-null-undef',
    'src/a.mts',
    'const ks = Object.keys(null)\n',
    'const ks = Object.keys(obj)\n',
  )
  assertRuleTriggers(
    'no-object-fromentries-primitive',
    'src/a.mts',
    'const o = Object.fromEntries(null)\n',
    'const o = Object.fromEntries(entries)\n',
  )
  assertRuleTriggers(
    'no-object-assign-null-undef-target',
    'src/a.mts',
    'const o = Object.assign(null, src)\n',
    'const o = Object.assign(target, src)\n',
  )
  assertRuleTriggers(
    'no-object-create-primitive-proto',
    'src/a.mts',
    'const o = Object.create(undefined)\n',
    'const o = Object.create(proto)\n',
  )
  assertRuleTriggers(
    'no-object-groupby-null-undef',
    'src/a.mts',
    'const g = Object.groupBy(null, fn)\n',
    'const g = Object.groupBy(items, fn)\n',
  )
  assertRuleTriggers(
    'no-map-groupby-null-undef',
    'src/a.mts',
    'const g = Map.groupBy(undefined, fn)\n',
    'const g = Map.groupBy(items, fn)\n',
  )
  assertRuleTriggers(
    'no-array-from-null-undef',
    'src/a.mts',
    'const a = Array.from(null)\n',
    'const a = Array.from(items)\n',
  )
  assertRuleTriggers(
    'no-array-from-async-null-undef',
    'src/a.mts',
    'const a = await Array.fromAsync(null)\n',
    'const a = await Array.fromAsync(source)\n',
  )
  assertRuleTriggers(
    'no-iterator-from-null-undef',
    'src/a.mts',
    'const it = Iterator.from(null)\n',
    'const it = Iterator.from(items)\n',
  )
  assertRuleTriggers(
    'no-unused-new-url-pattern-stmt',
    'src/a.mts',
    "new URLPattern({ pathname: '/a' })\n",
    "const p = new URLPattern({ pathname: '/a' })\n",
  )
  assertRuleTriggers(
    'no-unused-new-compression-stream-stmt',
    'src/a.mts',
    "new CompressionStream('gzip')\n",
    "const cs = new CompressionStream('gzip')\n",
  )
  assertRuleTriggers(
    'no-unused-new-broadcast-channel-stmt',
    'src/a.mts',
    "new BroadcastChannel('updates')\n",
    "const ch = new BroadcastChannel('updates')\n",
  )
})
