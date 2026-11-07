import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { walkSimple } from '../../../.claude/hooks/vowen/_shared/ast/core.mts'
import type { AcornNode } from '../../../.claude/hooks/vowen/_shared/ast/core.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'

type JobKind = NonNullable<ScriptMeta['heavyJob']>

export const HEAVY_JOB_ENTRIES: ReadonlyMap<string, JobKind> = new Map([
  ['scripts/vowen/test.mts', 'test'],
  ['scripts/vowen/cover/run.mts', 'coverage'],
  ['scripts/vowen/cover/shard.mts', 'coverage'],
  ['scripts/vowen/cover/aggregate.mts', 'coverage'],
  ['scripts/vowen/type.mts', 'type'],
  ['scripts/vowen/build/hook-bundle.mts', 'build'],
  ['scripts/vowen/build/hook-snapshot.mts', 'build'],
  ['scripts/vowen/build/snapshot-launcher.mts', 'build'],
  ['scripts/vowen/build/oxlint-bundle.mts', 'build'],
])

interface AdmissionNode extends AcornNode {
  name?: string | undefined
  value?: unknown | undefined
  id?: AdmissionNode | undefined
  init?: AdmissionNode | undefined
  expression?: AdmissionNode | undefined
  key?: AdmissionNode | undefined
  callee?: AdmissionNode | undefined
  arguments?: AdmissionNode[] | undefined
  properties?: AdmissionNode[] | undefined
}

function metadataObject(
  node: AdmissionNode | undefined,
): AdmissionNode | undefined {
  while (
    node &&
    ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression'].includes(
      node.type,
    )
  ) {
    node = node.expression
  }
  return node?.type === 'ObjectExpression' ? node : undefined
}

export function hasHeavyJobEntry(source: string, job: JobKind): boolean {
  const declarations = new Set<string>()
  const argumentsUsed: string[] = []
  walkSimple(source, {
    VariableDeclarator(value) {
      const node = value as AdmissionNode
      const initializer = metadataObject(node.init)
      if (!initializer || !node.id?.name) {
        return
      }
      const properties = initializer.properties ?? []
      if (
        properties.some(
          property =>
            (property.key?.name ?? property.key?.value) === 'heavyJob' &&
            (property.value as AdmissionNode | undefined)?.value === job,
        )
      ) {
        declarations.add(node.id.name)
      }
    },
    CallExpression(value) {
      const node = value as AdmissionNode
      if (node.callee?.name !== 'runMain') {
        return
      }
      const metadata = node.arguments?.[1]?.name
      if (metadata) {
        argumentsUsed.push(metadata)
      }
    },
  })
  return argumentsUsed.some(name => declarations.has(name))
}

export function inspectHeavyJobEntries(root: string): string[] {
  const findings: string[] = []
  const entries = new Map(HEAVY_JOB_ENTRIES)
  for (const entry of [
    'scripts/repo/validate-template.mts',
    'scripts/repo/build/run.mts',
  ]) {
    if (existsSync(path.join(root, entry))) {
      entries.set(entry, 'build')
    }
  }
  for (const [entry, kind] of entries) {
    const file = path.join(root, entry)
    if (
      !existsSync(file) ||
      !hasHeavyJobEntry(readFileSync(file, 'utf8'), kind)
    ) {
      findings.push(
        `${entry}: route the ${kind} entry through runMain with heavyJob metadata.`,
      )
    }
  }
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as { scripts?: Record<string, string> | undefined }
  const typeCommand = manifest.scripts?.['type']
  const typeEntry =
    typeCommand?.match(/^node (scripts\/[\w./-]+\.mts)$/u)?.[1] ?? ''
  const typeFile = path.join(root, typeEntry)
  if (
    !typeEntry ||
    normalizePath(typeEntry).split('/').includes('..') ||
    !existsSync(typeFile) ||
    !hasHeavyJobEntry(readFileSync(typeFile, 'utf8'), 'type')
  ) {
    findings.push(
      'package.json: route type through a scripts/**/*.mts entry with heavyJob metadata.',
    )
  }
  return findings
}

export function main() {
  const findings = inspectHeavyJobEntries(REPO_ROOT)
  return {
    __proto__: null,
    exitCode: findings.length ? 1 : 0,
    ...(findings.length ? { error: findings.join('\n') } : {}),
  }
}

const SCRIPT_META: ScriptMeta = {
  describe: 'checks heavy job admission on keel execution entries',
  help: 'Usage: node scripts/vowen/check/heavy-jobs-are-admitted.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
