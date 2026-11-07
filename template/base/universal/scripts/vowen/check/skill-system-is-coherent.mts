#!/usr/bin/env node
/**
 * Enforce catalog coverage and mandatory cross-skill handoff links.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { debugNs } from '@fleet/lib-stable/debug/output'

import {
  KEEL_SKILL_CATALOG,
  SKILL_HANDOFFS,
  KEEL_ONLY_SKILLS,
} from '../lib/skill-system.mts'
import { OWNS_RELOCATED_TESTS, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const keelOnlySet = new Set(KEEL_ONLY_SKILLS)

export function findSkillSystemDefects(
  names: readonly string[],
  sources: Readonly<Record<string, string>>,
  isKeel: boolean = OWNS_RELOCATED_TESTS,
): string[] {
  const actual = new Set(names)
  const catalogNames = Object.keys(KEEL_SKILL_CATALOG).filter(
    name => isKeel || !keelOnlySet.has(name),
  )
  const catalog = new Set(catalogNames)
  const defects = [
    ...[...actual]
      .filter(name => !catalog.has(name) && !keelOnlySet.has(name))
      .map(name => `uncatalogued skill: ${name}`),
    ...catalogNames
      .filter(name => !actual.has(name))
      .map(name => `missing skill: ${name}`),
  ]
  for (const [source, targets] of Object.entries(SKILL_HANDOFFS)) {
    for (const target of targets) {
      if (!sources[source]?.includes(`${target}/SKILL.md`)) {
        defects.push(`missing handoff: ${source} → ${target}`)
      }
    }
  }
  return defects.toSorted()
}

export async function main(): Promise<void> {
  const root = path.join(REPO_ROOT, '.claude/skills/vowen')
  const names = readdirSync(root).filter(name => !name.startsWith('_'))
  const sources = Object.fromEntries(
    names.map(name => {
      const file = path.join(root, name, 'SKILL.md')
      return [name, existsSync(file) ? readFileSync(file, 'utf8') : '']
    }),
  )
  const defects = findSkillSystemDefects(names, sources)
  if (defects.length === 0) {
    debugNs(
      'keel:check',
      'keel skill catalog and handoff graph are coherent.',
    )
    return
  }
  logger.error('keel skill-system defects:')
  for (const defect of defects) {
    logger.error(`  ${defect}`)
  }
  process.exitCode = 1
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks skill catalog coverage and cross-skill handoff links',
  help: 'Usage: node scripts/vowen/check/skill-system-is-coherent.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
