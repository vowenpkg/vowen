import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { parseDocument } from 'yaml'
import { REPO_ROOT } from '../paths.mts'

export interface KeelRoutingInventory {
  readonly scripts: readonly string[]
  readonly servers: readonly string[]
  readonly workflows: ReadonlyArray<{
    readonly name: string
    readonly path: string
    readonly inputs: readonly string[]
    readonly dispatchable: boolean
    readonly scheduled: boolean
  }>
  readonly diagnostics: readonly string[]
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(REPO_ROOT, file), 'utf8'),
    )
    return isPlainObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function readScripts(
  pkg: Record<string, unknown> | undefined,
  diagnostics: string[],
): string[] {
  const scriptsValue = pkg?.['scripts']
  const scripts: string[] = []
  if (!pkg || !isPlainObject(scriptsValue)) {
    diagnostics.push('package.json scripts could not be verified.')
    return scripts
  }
  for (const [name, value] of Object.entries(scriptsValue)) {
    if (typeof value === 'string') {
      scripts.push(name)
    } else {
      diagnostics.push(`package.json scripts.${name} is not a string.`)
    }
  }
  return scripts
}

function readServers(
  mcp: Record<string, unknown> | undefined,
  diagnostics: string[],
): string[] {
  const serverValue = mcp?.['mcpServers']
  if (!mcp || !isPlainObject(serverValue)) {
    diagnostics.push('.mcp.json server names could not be verified.')
    return []
  }
  return Object.keys(serverValue)
}

function readWorkflow(
  workflow: {
    readonly name: string
    readonly paths: readonly string[]
  },
  diagnostics: string[],
): KeelRoutingInventory['workflows'][number] | undefined {
  for (let index = 0; index < workflow.paths.length; index += 1) {
    const relative = workflow.paths[index]!
    try {
      const document = parseDocument(
        readFileSync(path.join(REPO_ROOT, relative), 'utf8'),
      )
      if (document.errors.length > 0) {
        diagnostics.push(`${relative} is malformed.`)
        continue
      }
      const dispatchable = document.hasIn(['on', 'workflow_dispatch'])
      const scheduled = document.hasIn(['on', 'schedule'])
      if (!dispatchable && !scheduled) {
        diagnostics.push(
          `${relative} has no recognized manual or scheduled trigger.`,
        )
        continue
      }
      if (
        workflow.name === 'sweep-jobs.yml' &&
        (!dispatchable ||
          !document.hasIn(['on', 'workflow_dispatch', 'inputs']))
      ) {
        diagnostics.push(
          `${relative} has no verified workflow_dispatch inputs.`,
        )
        continue
      }
      const workflowValue: unknown = document.toJSON()
      const onValue = isPlainObject(workflowValue)
        ? workflowValue['on']
        : undefined
      const dispatchValue = isPlainObject(onValue)
        ? onValue['workflow_dispatch']
        : undefined
      const inputValue = isPlainObject(dispatchValue)
        ? dispatchValue['inputs']
        : undefined
      const inputs = isPlainObject(inputValue) ? Object.keys(inputValue) : []
      return {
        name: workflow.name,
        path: relative,
        inputs,
        dispatchable,
        scheduled,
      }
    } catch {
      continue
    }
  }
  diagnostics.push(`Workflow target ${workflow.name} is missing or invalid.`)
  return undefined
}

export function readKeelRoutingInventory(): KeelRoutingInventory {
  const diagnostics: string[] = []
  const pkg = readJson('package.json')
  const mcp = readJson('.mcp.json')
  const scripts = readScripts(pkg, diagnostics)
  const servers = readServers(mcp, diagnostics)
  const workflows: Array<KeelRoutingInventory['workflows'][number]> = []
  const workflowDefinitions = [
    {
      name: 'cron-weekly-update.yml',
      paths: ['.github/workflows/cron-weekly-update.yml'],
    },
    { name: 'sweep-jobs.yml', paths: ['.github/workflows/sweep-jobs.yml'] },
    {
      name: 'publish-npm.yml',
      paths: [
        '.github/workflows/publish-npm.yml',
        'template/base/conditional/npm/.github/workflows/publish-npm.yml',
      ],
    },
  ] as const
  for (let index = 0; index < workflowDefinitions.length; index += 1) {
    const result = readWorkflow(workflowDefinitions[index]!, diagnostics)
    if (result) {
      workflows.push(result)
    }
  }
  return { scripts, servers, workflows, diagnostics }
}
