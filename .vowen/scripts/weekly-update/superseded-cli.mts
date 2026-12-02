#!/usr/bin/env node
/*
 * @file Print each PR number and head ref the rolling dependency PR
 *   supersedes, tab-separated and one per line, so the workflow can close the
 *   PR with one token and delete its branch with another.
 *
 *   Usage:
 *     gh pr list --repo "$REPO" --state open \
 *       --json number,headRefName,isCrossRepository,labels,author |
 *       node .vowen/scripts/weekly-update/superseded-cli.mts --branch weekly-update
 *
 *   Prints nothing when there is nothing to close, which is the steady state.
 */

import { getScriptArgs, writeScriptStdout } from '../process/script-output.mts'
import process from 'node:process'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

import { supersededPrNumbers } from './superseded.mts'

export function flag(
  argv: readonly string[],
  name: string,
): string | undefined {
  const i = argv.indexOf(name)
  return i === -1 ? undefined : argv[i + 1]
}

export async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return ''
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// A PR's label names. An unrecognized `labels` payload reads as no labels.
export function prLabelNames(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.map(l =>
    typeof l === 'object' && l !== null
      ? String((l as Record<string, unknown>)['name'] ?? '')
      : '',
  )
}

// Whether a PR's author is a bot. gh spells this four ways across its REST and
// GraphQL shapes, so all four count.
export function prAuthorIsBot(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const author = value as Record<string, unknown>
  return (
    author['is_bot'] === true ||
    author['isBot'] === true ||
    String(author['login'] ?? '').endsWith('[bot]') ||
    String(author['__typename'] ?? '') === 'Bot'
  )
}

// gh's shape to ours. An unrecognized payload yields an empty list, so a gh
// change can only ever close FEWER PRs, never more.
export function parsePrs(text: string): Array<{
  number: number
  headRefName: string
  isCrossRepository: boolean | undefined
  labels: string[]
  authorIsBot: boolean
}> {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(raw)) {
    return []
  }
  const out = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const pr = item as Record<string, unknown>
    out.push({
      number: Number(pr['number']),
      headRefName: String(pr['headRefName'] ?? ''),
      isCrossRepository:
        typeof pr['isCrossRepository'] === 'boolean'
          ? pr['isCrossRepository']
          : undefined,
      labels: prLabelNames(pr['labels']),
      authorIsBot: prAuthorIsBot(pr['author']),
    })
  }
  return out
}

export async function main(): Promise<void> {
  const branch = flag(getScriptArgs(), '--branch') ?? 'weekly-update'
  const prs = parsePrs(await readStdin())
  const numbers = supersededPrNumbers(prs, branch)
  if (numbers.length) {
    const headRefs = new Map(prs.map(pr => [pr.number, pr.headRefName]))
    const sameRepositoryHeads = new Map(
      prs.map(pr => [pr.number, pr.isCrossRepository === false]),
    )
    writeScriptStdout(
      `${numbers.map(number => `${number}\t${headRefs.get(number)}\t${sameRepositoryHeads.get(number)}`).join('\n')}\n`,
    )
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'prints the open PR numbers and head refs the rolling dependency PR supersedes from gh pr list JSON on stdin',
  help: `Usage: gh pr list --json number,headRefName,isCrossRepository,labels,author | node .vowen/scripts/weekly-update/superseded-cli.mts [flags]

  --branch <name>  the rolling PR's head branch (its own PR is excluded)`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
