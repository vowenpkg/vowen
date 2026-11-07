/**
 * @file Read the OpenCode harness configuration from config.json.
 */

import { readFileSync } from 'node:fs'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { OPENCODE_SPEC_PATH as SPEC_PATH } from '../../paths/setup/opencode.mts'

export function readOpencodeShellAskRules(): readonly string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(SPEC_PATH, 'utf8'))
  } catch {
    throw new Error(
      `Invalid OpenCode spec. Where: ${SPEC_PATH}. Saw unparseable JSON; wanted a JSON object. Fix the file's syntax.`,
    )
  }
  if (!isPlainObject(parsed)) {
    throw new Error(
      `Invalid OpenCode spec. Where: ${SPEC_PATH}. Saw a non-object; wanted a JSON object. Fix the file's shape.`,
    )
  }
  const rules = parsed['shellAskRules']
  if (
    !Array.isArray(rules) ||
    rules.some(rule => typeof rule !== 'string' || rule.length === 0)
  ) {
    throw new Error(
      `Invalid OpenCode shell ask rules. Where: ${SPEC_PATH} shellAskRules. Saw a non-string entry; wanted an array of non-empty patterns. Fix the shellAskRules field.`,
    )
  }
  return rules as readonly string[]
}
