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

test('Pass 52 (Loops 1,021–1,040) Node 26 Buffer/FS/URLSearchParams/Path/Zlib/Crypto/Util/Events/Clock rules trigger accurately', () => {
  assert.equal(SOURCE_INVARIANT_RULES.length, 1220)

  assertRuleTriggers(
    'no-buffer-from-empty-buffer-alloc',
    'src/a.mts',
    'const b = Buffer.from(Buffer.alloc(0))\n',
    'const b = Buffer.alloc(0)\n',
  )
  assertRuleTriggers(
    'no-buffer-alloc-zero-search',
    'src/a.mts',
    'const i = Buffer.alloc(0).indexOf(0x0a)\n',
    'const i = buf.indexOf(0x0a)\n',
  )
  assertRuleTriggers(
    'no-buffer-alloc-zero-swap',
    'src/a.mts',
    'const b = Buffer.alloc(0).swap16()\n',
    'const b = buf.swap16()\n',
  )
  assertRuleTriggers(
    'no-buffer-alloc-zero-copy',
    'src/a.mts',
    'const n = Buffer.alloc(0).copy(dest)\n',
    'const n = src.copy(dest)\n',
  )
  assertRuleTriggers(
    'no-fs-negative-fd-ops',
    'src/a.mts',
    'fstatSync(-1)\n',
    'fstatSync(fd)\n',
  )
  assertRuleTriggers(
    'no-url-searchparams-empty-tostring',
    'src/a.mts',
    'const q = new URLSearchParams().toString()\n',
    'const q = params.toString()\n',
  )
  assertRuleTriggers(
    'no-url-searchparams-empty-lookup',
    'src/a.mts',
    "const v = new URLSearchParams().get('a')\n",
    "const v = params.get('a')\n",
  )
  assertRuleTriggers(
    'no-path-relative-empty-empty',
    'src/a.mts',
    "const p = path.relative('', '')\n",
    'const p = path.relative(from, to)\n',
  )
  assertRuleTriggers(
    'no-zlib-crc32-empty-buffer',
    'src/a.mts',
    'const c = crc32(Buffer.alloc(0))\n',
    'const c = crc32(payload)\n',
  )
  assertRuleTriggers(
    'no-crypto-oneshot-hash-empty-algo',
    'src/a.mts',
    "const h = crypto.hash('', data)\n",
    "const h = crypto.hash('sha256', data)\n",
  )
  assertRuleTriggers(
    'no-util-isdeepstrictequal-self-ident',
    'src/a.mts',
    'const eq = util.isDeepStrictEqual(val, val)\n',
    'const eq = util.isDeepStrictEqual(a, b)\n',
  )
  assertRuleTriggers(
    'no-util-types-check-primitive-lit',
    'src/a.mts',
    'const ok = util.types.isDate(null)\n',
    'const ok = util.types.isDate(val)\n',
  )
  assertRuleTriggers(
    'no-events-geteventlisteners-non-emitter',
    'src/a.mts',
    "const ls = getEventListeners(null, 'data')\n",
    "const ls = getEventListeners(emitter, 'data')\n",
  )
  assertRuleTriggers(
    'no-events-once-empty-event-name',
    'src/a.mts',
    "await events.once(emitter, '')\n",
    "await events.once(emitter, 'close')\n",
  )
  assertRuleTriggers(
    'no-events-on-empty-event-name',
    'src/a.mts',
    "const it = events.on(emitter, '')\n",
    "const it = events.on(emitter, 'data')\n",
  )
  assertRuleTriggers(
    'no-zlib-sync-empty-buffer-alloc',
    'src/a.mts',
    'const z = gzipSync(Buffer.alloc(0))\n',
    'const z = gzipSync(payload)\n',
  )
  assertRuleTriggers(
    'no-process-hrtime-bigint-negative-cmp',
    'src/a.mts',
    'const bad = process.hrtime.bigint() < 0n\n',
    'const t0 = process.hrtime.bigint()\n',
  )
  assertRuleTriggers(
    'no-performance-now-negative-cmp',
    'src/a.mts',
    'const bad = performance.now() < 0\n',
    'const elapsed = performance.now() - start\n',
  )
  assertRuleTriggers(
    'no-date-now-negative-cmp',
    'src/a.mts',
    'const bad = Date.now() < 0\n',
    'const now = Date.now()\n',
  )
  assertRuleTriggers(
    'no-os-uptime-memory-negative-cmp',
    'src/a.mts',
    'const bad = os.freemem() < 0\n',
    'const free = os.freemem()\n',
  )
})

test('Pass 53 (Loops 1,041–1,060) registry/cloud/SaaS secrets, Oracle/Tencent IMDS SSRF, and gopher/tftp rules trigger accurately', () => {
  const hex8 = '01234567'
  const hex4 = '89ab'
  const hex12 = 'cdef01234567'
  const uuid = `${hex8}-${hex4}-${hex4}-${hex4}-${hex12}`

  assertRuleTriggers(
    'no-hardcoded-brevo-api-key',
    'src/a.mts',
    `const k = '${'xkeysib'}-${'a'.repeat(64)}-${'A'.repeat(16)}'\n`,
    'const k = process.env.BREVO_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-linear-oauth-token',
    'src/a.mts',
    `const k = '${'lin'}_oauth_${'a'.repeat(64)}'\n`,
    'const k = process.env.LINEAR_OAUTH_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-nuget-api-key',
    'src/a.mts',
    `const k = '${'oy2'}${'a'.repeat(43)}'\n`,
    'const k = process.env.NUGET_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-crates-io-token',
    'src/a.mts',
    `const k = '${'cio'}${'A'.repeat(32)}'\n`,
    'const k = process.env.CARGO_REGISTRY_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-clojars-deploy-token',
    'src/a.mts',
    `const k = '${'CLOJARS'}_${'a'.repeat(60)}'\n`,
    'const k = process.env.CLOJARS_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-fly-io-token',
    'src/a.mts',
    `const k = '${'fo1'}_${'A'.repeat(42)}'\n`,
    'const k = process.env.FLY_API_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-vercel-blob-rw-token',
    'src/a.mts',
    `const k = '${'vercel'}_blob_rw_store1234_${'A'.repeat(24)}'\n`,
    'const k = process.env.BLOB_READ_WRITE_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-sonarqube-token',
    'src/a.mts',
    `const k = '${'squ'}_${'a'.repeat(40)}'\n`,
    'const k = process.env.SONAR_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-readme-api-key',
    'src/a.mts',
    `const k = '${'rdme'}_${'a'.repeat(70)}'\n`,
    'const k = process.env.README_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-contentful-cma-token',
    'src/a.mts',
    `const k = '${'CFPAT'}-${'A'.repeat(43)}'\n`,
    'const k = process.env.CONTENTFUL_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-honeycomb-ingest-key',
    'src/a.mts',
    `const k = '${'hcaik'}_01${'A'.repeat(58)}'\n`,
    'const k = process.env.HONEYCOMB_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-axiom-api-token',
    'src/a.mts',
    `const k = '${'xaat'}-${uuid}'\n`,
    'const k = process.env.AXIOM_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-inngest-signing-key',
    'src/a.mts',
    `const k = '${'signkey'}-prod-${'a'.repeat(64)}'\n`,
    'const k = process.env.INNGEST_SIGNING_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-trigger-dev-secret-key',
    'src/a.mts',
    `const k = '${'tr'}_prod_${'A'.repeat(24)}'\n`,
    'const k = process.env.TRIGGER_SECRET_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-prefect-api-key',
    'src/a.mts',
    `const k = '${'pnu'}_${'A'.repeat(36)}'\n`,
    'const k = process.env.PREFECT_API_KEY\n',
  )
  assertRuleTriggers(
    'no-hardcoded-1password-sa-token',
    'src/a.mts',
    `const k = '${'ops'}_eyJ${'A'.repeat(84)}'\n`,
    'const k = process.env.OP_SERVICE_ACCOUNT_TOKEN\n',
  )
  assertRuleTriggers(
    'no-hardcoded-azure-storage-conn-str',
    'src/a.mts',
    `const s = '${'DefaultEndpointsProtocol'}=https;AccountName=demo;AccountKey=${'A'.repeat(44)}'\n`,
    'const s = process.env.AZURE_STORAGE_CONNECTION_STRING\n',
  )
  assertRuleTriggers(
    'no-oracle-legacy-metadata-http-endpoint',
    'src/a.mts',
    "const u = 'http://192.0.0.192/latest/'\n",
    'const u = process.env.METADATA_URL\n',
  )
  assertRuleTriggers(
    'no-tencent-metadata-http-endpoint',
    'src/a.mts',
    "const u = 'http://metadata.tencentyun.com/latest/meta-data/'\n",
    'const u = process.env.METADATA_URL\n',
  )
  assertRuleTriggers(
    'no-ssrf-gopher-or-tftp-url',
    'src/a.mts',
    "const u = 'gopher://internal.service:6379/_INFO'\n",
    "const u = 'https://api.example.com'\n",
  )
})

test('Pass 54 (Loops 1,061–1,080) ES2025 Float16/Base64/Hex, empty collection sizes/lookups, & Math/Atomics rules trigger accurately', () => {
  assertRuleTriggers(
    'no-float16-array-of-empty',
    'src/a.mts',
    'const a = Float16Array.of()\n',
    'const a = new Float16Array(0)\n',
  )
  assertRuleTriggers(
    'no-float16-array-from-empty',
    'src/a.mts',
    'const a = Float16Array.from([])\n',
    'const a = new Float16Array(0)\n',
  )
  assertRuleTriggers(
    'no-math-f16round-zero-or-one',
    'src/a.mts',
    'const n = Math.f16round(0)\n',
    'const n = Math.f16round(val)\n',
  )
  assertRuleTriggers(
    'no-uint8array-from-base64-empty',
    'src/a.mts',
    "const b = Uint8Array.fromBase64('')\n",
    'const b = Uint8Array.fromBase64(encoded)\n',
  )
  assertRuleTriggers(
    'no-uint8array-from-hex-empty',
    'src/a.mts',
    "const b = Uint8Array.fromHex('')\n",
    'const b = Uint8Array.fromHex(hex)\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-tobase64',
    'src/a.mts',
    'const s = new Uint8Array(0).toBase64()\n',
    'const s = bytes.toBase64()\n',
  )
  assertRuleTriggers(
    'no-uint8array-empty-tohex',
    'src/a.mts',
    'const s = new Uint8Array(0).toHex()\n',
    'const s = bytes.toHex()\n',
  )
  assertRuleTriggers(
    'no-uint8array-set-from-base64-empty',
    'src/a.mts',
    "buf.setFromBase64('')\n",
    'buf.setFromBase64(encoded)\n',
  )
  assertRuleTriggers(
    'no-uint8array-set-from-hex-empty',
    'src/a.mts',
    "buf.setFromHex('')\n",
    'buf.setFromHex(hex)\n',
  )
  assertRuleTriggers(
    'no-new-urlsearchparams-empty-size',
    'src/a.mts',
    'const n = new URLSearchParams().size\n',
    'const n = params.size\n',
  )
  assertRuleTriggers(
    'no-new-arraybuffer-zero-bytelength',
    'src/a.mts',
    'const n = new ArrayBuffer(0).byteLength\n',
    'const n = buf.byteLength\n',
  )
  assertRuleTriggers(
    'no-new-uint8array-zero-bytelength',
    'src/a.mts',
    'const n = new Uint8Array(0).byteLength\n',
    'const n = bytes.byteLength\n',
  )
  assertRuleTriggers(
    'no-new-dataview-empty-bytelength',
    'src/a.mts',
    'const n = new DataView(new ArrayBuffer(0)).byteLength\n',
    'const n = view.byteLength\n',
  )
  assertRuleTriggers(
    'no-new-headers-empty-lookup',
    'src/a.mts',
    "const v = new Headers().get('x-id')\n",
    "const v = headers.get('x-id')\n",
  )
  assertRuleTriggers(
    'no-new-formdata-empty-lookup',
    'src/a.mts',
    "const v = new FormData().get('field')\n",
    "const v = form.get('field')\n",
  )
  assertRuleTriggers(
    'no-math-random-out-of-range-cmp',
    'src/a.mts',
    'const bad = Math.random() < 0\n',
    'const ok = Math.random() < 0.5\n',
  )
  assertRuleTriggers(
    'no-math-sumprecise-empty-array',
    'src/a.mts',
    'const n = Math.sumPrecise([])\n',
    'const n = Math.sumPrecise(values)\n',
  )
  assertRuleTriggers(
    'no-uint8array-from-empty-set',
    'src/a.mts',
    'const b = Uint8Array.from(new Set())\n',
    'const b = new Uint8Array(0)\n',
  )
  assertRuleTriggers(
    'no-new-set-empty-string',
    'src/a.mts',
    "const s = new Set('')\n",
    'const s = new Set(chars)\n',
  )
  assertRuleTriggers(
    'no-atomics-islockfree-zero',
    'src/a.mts',
    'const ok = Atomics.isLockFree(0)\n',
    'const ok = Atomics.isLockFree(4)\n',
  )
})

test('Pass 55 (Loops 1,081–1,100) TypeScript unknown/unit utility-type degeneracy rules trigger accurately', () => {
  assertRuleTriggers(
    'no-ts-noinfer-unknown',
    'src/a.mts',
    'type T = NoInfer<unknown>\n',
    'type T = NoInfer<TVal>\n',
  )
  assertRuleTriggers(
    'no-ts-nonnullable-unknown',
    'src/a.mts',
    'type T = NonNullable<unknown>\n',
    'type T = NonNullable<MaybeVal>\n',
  )
  assertRuleTriggers(
    'no-ts-this-parameter-type-unit',
    'src/a.mts',
    'type T = ThisParameterType<void>\n',
    'type T = ThisParameterType<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-omit-this-parameter-unit',
    'src/a.mts',
    'type T = OmitThisParameter<null>\n',
    'type T = OmitThisParameter<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-promise-unknown',
    'src/a.mts',
    'type T = Awaited<Promise<unknown>>\n',
    'type T = Awaited<Promise<Config>>\n',
  )
  assertRuleTriggers(
    'no-ts-awaited-promise-empty-object',
    'src/a.mts',
    'type T = Awaited<Promise<{}>>\n',
    'type T = Awaited<Promise<Config>>\n',
  )
  assertRuleTriggers(
    'no-ts-record-unit-primitive-key',
    'src/a.mts',
    'type T = Record<void, string>\n',
    'type T = Record<string, string>\n',
  )
  assertRuleTriggers(
    'no-ts-exclude-disjoint-units',
    'src/a.mts',
    'type T = Exclude<null, undefined>\n',
    "type T = Exclude<Status, 'idle'>\n",
  )
  assertRuleTriggers(
    'no-ts-extract-disjoint-units',
    'src/a.mts',
    'type T = Extract<null, undefined>\n',
    "type T = Extract<Status, 'ok'>\n",
  )
  assertRuleTriggers(
    'no-ts-omit-unit-primitive',
    'src/a.mts',
    "type T = Omit<void, 'a'>\n",
    "type T = Omit<Config, 'a'>\n",
  )
  assertRuleTriggers(
    'no-ts-pick-unit-primitive',
    'src/a.mts',
    "type T = Pick<null, 'a'>\n",
    "type T = Pick<Config, 'a'>\n",
  )
  assertRuleTriggers(
    'no-ts-return-type-unit-primitive',
    'src/a.mts',
    'type T = ReturnType<void>\n',
    'type T = ReturnType<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-parameters-unit-primitive',
    'src/a.mts',
    'type T = Parameters<null>\n',
    'type T = Parameters<typeof fn>\n',
  )
  assertRuleTriggers(
    'no-ts-constructor-params-unit-primitive',
    'src/a.mts',
    'type T = ConstructorParameters<undefined>\n',
    'type T = ConstructorParameters<typeof MyClass>\n',
  )
  assertRuleTriggers(
    'no-ts-instance-type-unit-primitive',
    'src/a.mts',
    'type T = InstanceType<void>\n',
    'type T = InstanceType<typeof MyClass>\n',
  )
  assertRuleTriggers(
    'no-ts-uppercase-unit-primitive',
    'src/a.mts',
    'type T = Uppercase<void>\n',
    'type T = Uppercase<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-lowercase-unit-primitive',
    'src/a.mts',
    'type T = Lowercase<null>\n',
    'type T = Lowercase<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-capitalize-unit-primitive',
    'src/a.mts',
    'type T = Capitalize<undefined>\n',
    'type T = Capitalize<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-uncapitalize-unit-primitive',
    'src/a.mts',
    'type T = Uncapitalize<void>\n',
    'type T = Uncapitalize<KeyName>\n',
  )
  assertRuleTriggers(
    'no-ts-readonly-set-map-void',
    'src/a.mts',
    'type T = ReadonlySet<void>\n',
    'type T = ReadonlySet<string>\n',
  )
})

test('Pass 56 (Loops 1,101–1,120) WeakRef/FinalizationRegistry/Proxy/Reflect/Object primitive guards & discarded statements trigger accurately', () => {
  assertRuleTriggers(
    'no-new-weakref-primitive',
    'src/a.mts',
    'const r = new WeakRef(null)\n',
    'const r = new WeakRef(target)\n',
  )
  assertRuleTriggers(
    'no-new-finalization-registry-non-fn',
    'src/a.mts',
    'const fr = new FinalizationRegistry(null)\n',
    'const fr = new FinalizationRegistry(cleanup)\n',
  )
  assertRuleTriggers(
    'no-new-proxy-primitive-target',
    'src/a.mts',
    'const p = new Proxy(null, handler)\n',
    'const p = new Proxy(target, handler)\n',
  )
  assertRuleTriggers(
    'no-new-proxy-primitive-handler',
    'src/a.mts',
    'const p = new Proxy(target, null)\n',
    'const p = new Proxy(target, handler)\n',
  )
  assertRuleTriggers(
    'no-proxy-revocable-primitive-target',
    'src/a.mts',
    'const p = Proxy.revocable(null, handler)\n',
    'const p = Proxy.revocable(target, handler)\n',
  )
  assertRuleTriggers(
    'no-reflect-get-primitive-target',
    'src/a.mts',
    "const v = Reflect.get(null, 'k')\n",
    "const v = Reflect.get(obj, 'k')\n",
  )
  assertRuleTriggers(
    'no-reflect-set-primitive-target',
    'src/a.mts',
    "Reflect.set(null, 'k', 1)\n",
    "Reflect.set(obj, 'k', 1)\n",
  )
  assertRuleTriggers(
    'no-reflect-has-primitive-target',
    'src/a.mts',
    "const ok = Reflect.has(null, 'k')\n",
    "const ok = Reflect.has(obj, 'k')\n",
  )
  assertRuleTriggers(
    'no-reflect-ownkeys-primitive-target',
    'src/a.mts',
    'const ks = Reflect.ownKeys(null)\n',
    'const ks = Reflect.ownKeys(obj)\n',
  )
  assertRuleTriggers(
    'no-reflect-getprototypeof-primitive',
    'src/a.mts',
    'const p = Reflect.getPrototypeOf(null)\n',
    'const p = Reflect.getPrototypeOf(obj)\n',
  )
  assertRuleTriggers(
    'no-reflect-construct-non-fn',
    'src/a.mts',
    'Reflect.construct(null, args)\n',
    'Reflect.construct(Ctor, args)\n',
  )
  assertRuleTriggers(
    'no-reflect-defineproperty-primitive',
    'src/a.mts',
    "Reflect.defineProperty(null, 'k', { value: 1 })\n",
    "Reflect.defineProperty(obj, 'k', { value: 1 })\n",
  )
  assertRuleTriggers(
    'no-reflect-getownpropdesc-primitive',
    'src/a.mts',
    "const d = Reflect.getOwnPropertyDescriptor(null, 'k')\n",
    "const d = Reflect.getOwnPropertyDescriptor(obj, 'k')\n",
  )
  assertRuleTriggers(
    'no-reflect-isextensible-primitive',
    'src/a.mts',
    'const ok = Reflect.isExtensible(null)\n',
    'const ok = Reflect.isExtensible(obj)\n',
  )
  assertRuleTriggers(
    'no-reflect-preventextensions-primitive',
    'src/a.mts',
    'Reflect.preventExtensions(null)\n',
    'Reflect.preventExtensions(obj)\n',
  )
  assertRuleTriggers(
    'no-object-defineproperty-primitive',
    'src/a.mts',
    "Object.defineProperty(null, 'k', { value: 1 })\n",
    "Object.defineProperty(obj, 'k', { value: 1 })\n",
  )
  assertRuleTriggers(
    'no-object-defineproperties-primitive',
    'src/a.mts',
    'Object.defineProperties(null, descriptors)\n',
    'Object.defineProperties(obj, descriptors)\n',
  )
  assertRuleTriggers(
    'no-unused-new-weakref-stmt',
    'src/a.mts',
    'new WeakRef(target)\n',
    'const r = new WeakRef(target)\n',
  )
  assertRuleTriggers(
    'no-unused-new-finalization-registry-stmt',
    'src/a.mts',
    'new FinalizationRegistry(cleanup)\n',
    'const fr = new FinalizationRegistry(cleanup)\n',
  )
  assertRuleTriggers(
    'no-unused-new-dom-exception-stmt',
    'src/a.mts',
    'new DOMException()\n',
    'throw new DOMException()\n',
  )
})
