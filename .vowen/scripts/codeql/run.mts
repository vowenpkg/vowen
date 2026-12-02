import process from 'node:process'
import { REPO_ROOT } from '../paths.mts'
import { prepareCodeqlBundle } from './prepare.mts'
import { applyCodeqlProposal } from './apply.mts'
import { auditTriggeredWorkflows } from './workflow-audit.mts'
import { createCodeqlReceipt, validateSarifPair } from './evidence.mts'
import { isRecord, readJsonFile, writeJsonFile } from './policy.mts'
import type { CodeqlBundle } from './policy.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

function optionsFrom(args: readonly string[]): Map<string, string> {
  const options = new Map<string, string>()
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index]
    if (!key?.startsWith('--') || key === '--json') {
      continue
    }
    const value = args[index + 1]
    if (!value || value.startsWith('--') || options.has(key)) {
      throw new Error(`CodeQL option is missing a value or is repeated: ${key}`)
    }
    options.set(key, value)
    index += 1
  }
  return options
}

function requiredOption(config: Map<string, string>, key: string): string {
  const value = config.get(key)
  if (!value) {
    throw new Error(`CodeQL command requires ${key}.`)
  }
  return value
}

async function main(args: string[]): Promise<number> {
  const command = args[0]
  const options = optionsFrom(args.slice(1))
  if (command === 'prepare') {
    const alertValue = options.get('--alert')
    const alertNumber =
      alertValue === undefined ? undefined : Number(alertValue)
    if (
      alertNumber !== undefined &&
      (!Number.isSafeInteger(alertNumber) || alertNumber < 1)
    ) {
      throw new Error('--alert must be a positive alert number.')
    }
    const result = await prepareCodeqlBundle(REPO_ROOT, {
      ...(alertNumber === undefined ? {} : { alertNumber }),
      output: requiredOption(options, '--output'),
    })
    process.stdout.write(JSON.stringify(result) + '\n')
    return 0
  }
  if (command === 'apply') {
    const result = await applyCodeqlProposal(REPO_ROOT, {
      bundleFile: requiredOption(options, '--bundle'),
      proposalFile: requiredOption(options, '--proposal'),
      output: requiredOption(options, '--output'),
    })
    process.stdout.write(JSON.stringify(result) + '\n')
    return 0
  }
  if (command === 'audit') {
    const result = await auditTriggeredWorkflows({
      repositoryRoot: REPO_ROOT,
      defaultBranch: requiredOption(options, '--default-branch'),
    })
    await writeJsonFile(requiredOption(options, '--output'), result)
    process.stdout.write(JSON.stringify(result) + '\n')
    return result.status === 'safe' ? 0 : 1
  }
  if (command === 'compare') {
    const bundleValue = await readJsonFile(requiredOption(options, '--bundle'))
    if (!isRecord(bundleValue)) {
      throw new Error('CodeQL bundle is not an object.')
    }
    const result = await validateSarifPair(
      REPO_ROOT,
      bundleValue as unknown as CodeqlBundle,
      requiredOption(options, '--baseline-sarif'),
      requiredOption(options, '--candidate-sarif'),
    )
    process.stdout.write(JSON.stringify(result) + '\n')
    return 0
  }
  if (command === 'receipt') {
    const result = await createCodeqlReceipt({
      bundleFile: requiredOption(options, '--bundle'),
      candidateBindingFile: requiredOption(options, '--candidate-binding'),
      candidateSourceRoot: requiredOption(options, '--candidate-source-root'),
      auditDigest: requiredOption(options, '--audit-digest'),
      baselineDatabase: requiredOption(options, '--baseline-database'),
      candidateDatabase: requiredOption(options, '--candidate-database'),
      baselineSarif: requiredOption(options, '--baseline-sarif'),
      candidateSarif: requiredOption(options, '--candidate-sarif'),
      output: requiredOption(options, '--output'),
    })
    process.stdout.write(JSON.stringify(result) + '\n')
    return 0
  }
  throw new Error(
    'Usage: codeql <prepare|apply|audit|compare|receipt> [options]',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'binds, validates, and records isolated CodeQL alert repair proposals',
  help: 'Usage: node .vowen/scripts/codeql/run.mts <prepare|apply|audit|compare|receipt> [options]',
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)), SCRIPT_META)
}
