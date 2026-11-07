import { extensionChrome } from './chrome.mts'
import { response } from './state.mts'
import type { BrowserBridgeRequest } from './types.mts'
import type { BrowserBridgeResponse } from '../protocol.mts'

interface MutationReceipt {
  requestId: string
  requestDigest: string
  sessionId?: string | undefined
  response: BrowserBridgeResponse
}

const receiptsKey = 'keelBrowserMutationReceipts'
const mutationReceipts = new Map<string, MutationReceipt>()
let mutationReceiptsUnavailable = false
let mutationReceiptWrite = Promise.resolve()
const mutationReceiptLimit = 32

export function inspectMutationReceipts() {
  const effects = { none: 0, committed: 0, unknown: 0 }
  const unknown = []
  for (const receipt of mutationReceipts.values()) {
    effects[receipt.response.effect] += 1
    if (receipt.response.effect === 'unknown' && unknown.length < 16) {
      unknown.push({
        handle: browserRequestDigest([
          receipt.requestId,
          receipt.requestDigest,
        ]),
        effect: 'unknown',
        errorCategory:
          receipt.response.error?.code === 'MUTATION_RECEIPT_RESERVED'
            ? 'interrupted-or-pending'
            : receipt.response.error
              ? 'unclassified-failure'
              : 'no-error',
      })
    }
  }
  return {
    __proto__: null,
    available: !mutationReceiptsUnavailable,
    total: mutationReceipts.size,
    capacity: mutationReceiptLimit,
    capacityScope: 'per-session; unscoped receipts are shared',
    effects,
    unknown,
    truncated: effects.unknown > unknown.length,
  }
}

function queueMutationReceiptWrite<Result>(action: () => Promise<Result>) {
  const result = mutationReceiptWrite.then(action)
  mutationReceiptWrite = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

function mutationReceiptAppliesToSession(
  receipt: MutationReceipt,
  sessionId: string | undefined,
): boolean {
  return (
    sessionId === undefined ||
    receipt.sessionId === undefined ||
    receipt.sessionId === sessionId
  )
}

function makeMutationReceiptRoom(
  receipts: Map<string, MutationReceipt>,
  request: BrowserBridgeRequest,
): boolean {
  const sessionId =
    typeof request.sessionId === 'string' && request.sessionId.length > 0
      ? request.sessionId
      : undefined
  let applicableCount = 0
  for (const receipt of receipts.values()) {
    if (mutationReceiptAppliesToSession(receipt, sessionId)) {
      applicableCount += 1
    }
  }
  for (const [requestId, receipt] of receipts) {
    if (
      applicableCount < mutationReceiptLimit ||
      !mutationReceiptAppliesToSession(receipt, sessionId)
    ) {
      break
    }
    if (receipt.response.effect !== 'unknown') {
      receipts.delete(requestId)
      applicableCount -= 1
    }
  }
  return applicableCount < mutationReceiptLimit
}

async function persistMutationReceipts(receipts: Map<string, MutationReceipt>) {
  try {
    await extensionChrome.storage.local.set({
      [receiptsKey]: [...receipts.values()],
    })
  } catch (error) {
    mutationReceiptsUnavailable = true
    for (const [requestId, receipt] of receipts) {
      if (receipt.response.effect === 'unknown') {
        mutationReceipts.set(requestId, receipt)
      }
    }
    throw error
  }
  mutationReceipts.clear()
  for (const [requestId, receipt] of receipts) {
    mutationReceipts.set(requestId, receipt)
  }
}

export function mutationReceiptsContainUnknown(): boolean {
  return (
    mutationReceiptsUnavailable ||
    [...mutationReceipts.values()].some(
      receipt => receipt.response.effect === 'unknown',
    )
  )
}

export function mutationReceiptsBlockSession(sessionId: string): boolean {
  return (
    mutationReceiptsUnavailable ||
    [...mutationReceipts.values()].some(
      receipt =>
        receipt.response.effect === 'unknown' &&
        (!receipt.sessionId || receipt.sessionId === sessionId),
    )
  )
}

function mutationReceiptSessionScopeIsValid(receipt: unknown): boolean {
  if (typeof receipt !== 'object' || receipt === null) {
    return false
  }
  if (!Object.hasOwn(receipt, 'sessionId')) {
    return true
  }
  const sessionId = Reflect.get(receipt, 'sessionId')
  return typeof sessionId === 'string' && sessionId.length > 0
}

export async function restoreMutationReceipts(): Promise<void> {
  mutationReceiptsUnavailable = true
  const storedReceipts = await extensionChrome.storage.local.get(receiptsKey)
  const receipts =
    storedReceipts[receiptsKey] === undefined ? [] : storedReceipts[receiptsKey]
  if (!Array.isArray(receipts)) {
    throw new Error(
      'Browser mutation receipts are invalid. Where: Chrome local storage. Saw a non-array value; wanted persisted mutation receipts. Fix: inspect interrupted actions before repairing bridge state.',
    )
  }
  const requestIds = new Set<string>()
  for (const receipt of receipts) {
    if (
      !receipt ||
      !['requestId', 'requestDigest'].every(
        key => typeof receipt[key] === 'string' && receipt[key].length > 0,
      ) ||
      !mutationReceiptSessionScopeIsValid(receipt) ||
      requestIds.has(receipt.requestId)
    ) {
      throw new Error(
        'Browser mutation receipt is invalid. Where: Chrome local storage. Saw an incomplete receipt; wanted a request identity and digest. Fix: inspect the interrupted action before repairing bridge state.',
      )
    }
    requestIds.add(receipt.requestId)
    const result = receipt.response
    if (
      typeof result !== 'object' ||
      result === null ||
      result.requestId !== receipt.requestId ||
      typeof result.ok !== 'boolean' ||
      !['none', 'committed', 'unknown'].includes(result.effect)
    ) {
      throw new Error(
        'Browser mutation receipt is invalid. Where: Chrome local storage. Saw an incomplete response; wanted a persisted mutation result. Fix: inspect the interrupted action before repairing bridge state.',
      )
    }
  }
  mutationReceipts.clear()
  for (let index = 0, { length } = receipts; index < length; index += 1) {
    const receipt = receipts[index]
    mutationReceipts.set(receipt.requestId, receipt as MutationReceipt)
  }
  mutationReceiptsUnavailable = false
}

const SHA256_CONSTANTS = [
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
]

function canonicalBrowserRequestValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalBrowserRequestValue)
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  const result: Record<string, unknown> = { __proto__: null }
  const keys = Object.keys(value).toSorted()
  for (let index = 0, { length } = keys; index < length; index += 1) {
    const key = keys[index]!
    result[key] = canonicalBrowserRequestValue(
      (value as Record<string, unknown>)[key],
    )
  }
  return result
}

function rotateBrowserDigestWord(value: number, count: number): number {
  return (value >>> count) | (value << (32 - count))
}

function browserRequestDigest(request: unknown): string {
  const source = new TextEncoder().encode(
    JSON.stringify(canonicalBrowserRequestValue(request)),
  )
  const paddedLength = Math.ceil((source.length + 9) / 64) * 64
  const bytes = new Uint8Array(paddedLength)
  bytes.set(source)
  bytes[source.length] = 0x80
  const bitLength = BigInt(source.length) * 8n
  new DataView(bytes.buffer).setBigUint64(paddedLength - 8, bitLength)
  const hash = new Uint32Array([
    0x6a_09_e6_67, 0xbb_67_ae_85, 0x3c_6e_f3_72, 0xa5_4f_f5_3a, 0x51_0e_52_7f,
    0x9b_05_68_8c, 0x1f_83_d9_ab, 0x5b_e0_cd_19,
  ])
  const words = new Uint32Array(64)
  const view = new DataView(bytes.buffer)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4)
    }
    for (let index = 16; index < 64; index += 1) {
      const first = words[index - 15]!
      const second = words[index - 2]!
      const smallFirst =
        rotateBrowserDigestWord(first, 7) ^
        rotateBrowserDigestWord(first, 18) ^
        (first >>> 3)
      const smallSecond =
        rotateBrowserDigestWord(second, 17) ^
        rotateBrowserDigestWord(second, 19) ^
        (second >>> 10)
      words[index] =
        (words[index - 16]! + smallFirst + words[index - 7]! + smallSecond) >>>
        0
    }
    let { 0: a, 1: b, 2: c, 3: d, 4: e, 5: f, 6: g, 7: h } = hash
    for (let index = 0; index < 64; index += 1) {
      const largeFirst =
        rotateBrowserDigestWord(e!, 6) ^
        rotateBrowserDigestWord(e!, 11) ^
        rotateBrowserDigestWord(e!, 25)
      const choice = (e! & f!) ^ (~e! & g!)
      const first =
        (h! +
          largeFirst +
          choice +
          SHA256_CONSTANTS[index]! +
          words[index]!) >>>
        0
      const largeSecond =
        rotateBrowserDigestWord(a!, 2) ^
        rotateBrowserDigestWord(a!, 13) ^
        rotateBrowserDigestWord(a!, 22)
      const majority = (a! & b!) ^ (a! & c!) ^ (b! & c!)
      const second = (largeSecond + majority) >>> 0
      ;[a, b, c, d, e, f, g, h] = [
        (first + second) >>> 0,
        a,
        b,
        c,
        (d! + first) >>> 0,
        e,
        f,
        g,
      ]
    }
    const state = [a!, b!, c!, d!, e!, f!, g!, h!]
    for (let index = 0; index < 8; index += 1) {
      hash[index] = (hash[index]! + state[index]!) >>> 0
    }
  }
  return [...hash].map(value => value.toString(16).padStart(8, '0')).join('')
}

export function replayMutationReceipt(
  request: BrowserBridgeRequest,
): BrowserBridgeResponse | undefined {
  const receipt = mutationReceipts.get(request.requestId)
  if (!receipt) {
    return undefined
  }
  if (receipt.requestDigest !== browserRequestDigest(request)) {
    return response(request, { code: 'REQUEST_ID_REUSED', ok: false })
  }
  return receipt.response
}

function mutationReceiptSessionScope(request: BrowserBridgeRequest): {
  sessionId?: string | undefined
} {
  return typeof request.sessionId === 'string' && request.sessionId.length > 0
    ? { sessionId: request.sessionId }
    : {}
}

export async function saveMutationReceipt(
  request: BrowserBridgeRequest,
  result: BrowserBridgeResponse,
): Promise<void> {
  await queueMutationReceiptWrite(async () => {
    const next = new Map(mutationReceipts)
    if (
      !next.has(request.requestId) &&
      !makeMutationReceiptRoom(next, request)
    ) {
      throw new Error('MUTATION_RECEIPT_CAPACITY')
    }
    next.set(request.requestId, {
      requestId: request.requestId,
      requestDigest: browserRequestDigest(request),
      ...mutationReceiptSessionScope(request),
      response: result,
    })
    await persistMutationReceipts(next)
  })
}

export function reserveMutationReceipt(request: BrowserBridgeRequest) {
  return queueMutationReceiptWrite(async () => {
    const replay = replayMutationReceipt(request)
    if (replay) {
      return replay
    }
    if (mutationReceiptsUnavailable) {
      return response(request, { code: 'MUTATION_RECEIPT_UNAVAILABLE' })
    }
    const next = new Map(mutationReceipts)
    if (!makeMutationReceiptRoom(next, request)) {
      return response(request, { code: 'MUTATION_RECEIPT_CAPACITY' })
    }
    next.set(request.requestId, {
      requestId: request.requestId,
      requestDigest: browserRequestDigest(request),
      ...mutationReceiptSessionScope(request),
      response: response(request, {
        code: 'MUTATION_RECEIPT_RESERVED',
        effect: 'unknown',
      }),
    })
    try {
      await persistMutationReceipts(next)
    } catch {
      return response(request, { code: 'MUTATION_RECEIPT_UNAVAILABLE' })
    }
    return undefined
  })
}

export async function finalizeMutationReceipt(
  request: BrowserBridgeRequest,
  result: BrowserBridgeResponse,
) {
  if (result.effect !== 'none') {
    await saveMutationReceipt(request, result)
    return
  }
  await queueMutationReceiptWrite(async () => {
    const next = new Map(mutationReceipts)
    next.delete(request.requestId)
    await persistMutationReceipts(next)
  })
}
