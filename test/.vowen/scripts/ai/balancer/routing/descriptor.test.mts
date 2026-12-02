import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const OFFLOAD_PROVIDERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/offload/providers.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../../offload-providers.mts' &&
      context.parentURL?.endsWith('/routing/catalog.mts')
    ) {
      return { shortCircuit: true, url: OFFLOAD_PROVIDERS_URL }
    }
    return nextResolve(specifier, context)
  },
})

const { parseTaskDescriptor } =
  await import('../../../../../../.vowen/scripts/ai/balancer/routing/descriptor.mts')

function validInput(): Record<string, unknown> {
  return {
    access: 'write',
    blastRadius: 'repository',
    breadth: 'package',
    capabilities: ['write', 'custom-b', 'read', 'custom-a', 'read'],
    category: '  code-review-2  ',
    context: 'medium',
    duration: 'medium',
    independentAuthorship: true,
    network: 'optional',
    repositoryRules: false,
    reversibility: 'guarded',
    taskClass: 'implementation',
  }
}

test('parseTaskDescriptor normalizes valid descriptors and orders capabilities', () => {
  const parsed = parseTaskDescriptor(validInput())
  assert.deepEqual(parsed, {
    access: 'write',
    blastRadius: 'repository',
    breadth: 'package',
    capabilities: ['read', 'write', 'custom-a', 'custom-b'],
    category: 'code-review-2',
    context: 'medium',
    duration: 'medium',
    independentAuthorship: true,
    network: 'optional',
    repositoryRules: false,
    reversibility: 'guarded',
    taskClass: 'implementation',
  })

  const minimal = parseTaskDescriptor({
    access: 'read',
    blastRadius: 'local',
    breadth: 'one-file',
    capabilities: ['unknown-z', 'network', 'unknown-a', 'browser'],
    category: 'a'.repeat(64),
    context: 'small',
    duration: 'short',
    independentAuthorship: false,
    network: 'forbidden',
    repositoryRules: true,
    reversibility: 'reversible',
    taskClass: 'mechanical',
  })
  assert.deepEqual(minimal.capabilities, [
    'browser',
    'network',
    'unknown-a',
    'unknown-z',
  ])
})

test('parseTaskDescriptor rejects non-objects, invalid fields, and incomplete schemas', () => {
  const invalidPayloads: unknown[] = [
    null,
    undefined,
    'descriptor',
    42,
    [],
    { ...validInput(), category: 123 },
    { ...validInput(), category: '   ' },
    { ...validInput(), category: 'a'.repeat(65) },
    { ...validInput(), category: 'BadCategory' },
    { ...validInput(), category: '1invalid' },
    { ...validInput(), access: 'execute' },
    { ...validInput(), access: 99 },
    { ...validInput(), capabilities: 'read' },
    { ...validInput(), capabilities: [123] },
    { ...validInput(), capabilities: [''] },
    { ...validInput(), capabilities: ['a'.repeat(33)] },
    { ...validInput(), capabilities: ['InvalidCap'] },
    {
      ...validInput(),
      capabilities: Array.from({ length: 17 }, (_, i) => `cap-${i}`),
    },
    { ...validInput(), network: 'always' },
    { ...validInput(), breadth: 'world' },
    { ...validInput(), duration: 'forever' },
    { ...validInput(), context: 'tiny' },
    { ...validInput(), taskClass: 'other' },
    { ...validInput(), reversibility: 'permanent' },
    { ...validInput(), blastRadius: 'global' },
    { ...validInput(), repositoryRules: 'true' },
    { ...validInput(), independentAuthorship: undefined },
  ]

  for (const payload of invalidPayloads) {
    assert.throws(
      () => parseTaskDescriptor(payload),
      /Invalid task descriptor\. Where: routing input\./,
    )
  }
})
