import type { BrowserJevPolicy } from './types.mts'

export const BROWSER_JEV_POLICY_VERSION = '1'

export const DEFAULT_BROWSER_JEV_POLICY: BrowserJevPolicy = Object.freeze({
  confidenceThreshold: 0.8,
  marginThreshold: 0.25,
  maxElements: 64,
  maxObservationBytes: 32_768,
  maxObservationAgeMs: 5000,
  maxObservationMs: 2000,
  maxStringCharacters: 160,
  maxTextCharacters: 2000,
  mode: 'off',
})

export function validateBrowserJevPolicy(
  policy: BrowserJevPolicy,
): BrowserJevPolicy {
  for (const [name, value] of [
    ['confidenceThreshold', policy.confidenceThreshold],
    ['marginThreshold', policy.marginThreshold],
  ] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(
        `Browser JEV policy is invalid. Where: ${name}. Saw: ${value}; wanted a finite probability from 0 through 1. Fix: correct the browser JEV policy.`,
      )
    }
  }
  for (const [name, value] of [
    ['maxElements', policy.maxElements],
    ['maxObservationBytes', policy.maxObservationBytes],
    ['maxObservationAgeMs', policy.maxObservationAgeMs],
    ['maxObservationMs', policy.maxObservationMs],
    ['maxStringCharacters', policy.maxStringCharacters],
    ['maxTextCharacters', policy.maxTextCharacters],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(
        `Browser JEV policy is invalid. Where: ${name}. Saw: ${value}; wanted a positive safe integer. Fix: correct the browser JEV policy.`,
      )
    }
  }
  return Object.freeze({ ...policy })
}
