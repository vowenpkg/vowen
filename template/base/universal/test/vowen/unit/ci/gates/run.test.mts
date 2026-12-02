import { describe, expect, it } from 'vitest'

import {
  buildCiGatePlan,
  parseCiGateArgs,
  runCiGatePlan,
  validateCiGateInvocation,
} from '../../../../../../../../.vowen/scripts/ci/gates/run.mts'

describe('ci gates', () => {
  it('defaults to the full local gate plan with no flags', () => {
    expect(parseCiGateArgs([])).toEqual({ remote: false })
  })

  it('runs the full plan without duplicating template prerequisites', () => {
    const scripts = new Set([
      'build',
      'check',
      'check:dogfood-lint',
      'check:scripts-tested',
      'format:check',
      'lint',
      'template:check',
      'template:check:format',
    ])
    const phases = buildCiGatePlan({
      hasScript: name => scripts.has(name),
      hasTemplate: true,
    })

    expect(phases.map(phase => phase.id)).toEqual([
      'build',
      'check',
      'test',
      'template:check',
      'check:quality',
      'lint',
      'format:check',
      'check:dogfood-lint',
      'template:check:format',
      'check:scripts-tested',
    ])
  })

  it('builds the template stage from available repository scripts', () => {
    const scripts = new Set(['build', 'check:scripts-tested', 'template:check'])
    const phases = buildCiGatePlan({
      hasScript: name => scripts.has(name),
      hasTemplate: true,
      stage: 'template',
    })

    expect(phases.map(phase => phase.id)).toEqual(['build', 'template:check'])
  })

  it.each([
    ['check', ['run', 'check', '--all', '--release']],
    ['test', ['test', '--ci']],
  ] as const)('builds the %s stage without extra flags', (stage, args) => {
    const phases = buildCiGatePlan({
      hasScript: () => false,
      hasTemplate: false,
      stage,
    })
    expect(phases).toEqual([{ args, command: 'pnpm', id: stage }])
  })

  it('runs quality-category checks in the quality stage', () => {
    const phases = buildCiGatePlan({
      hasScript: name => name === 'check',
      hasTemplate: false,
      stage: 'quality',
    })

    expect(phases).toEqual([
      {
        args: ['run', 'check', '--category=quality'],
        command: 'pnpm',
        disposition: 'advisory',
        id: 'check:quality',
      },
    ])
  })

  it('builds coverage stages from their required shard options', () => {
    expect(
      buildCiGatePlan({
        hasScript: () => false,
        hasTemplate: false,
        shard: '2/3',
        stage: 'cover-shard',
      }),
    ).toEqual([
      {
        args: ['run', 'cover:shard', '--shard=2/3'],
        command: 'pnpm',
        id: 'cover-shard',
      },
    ])
    expect(
      buildCiGatePlan({
        hasScript: () => false,
        hasTemplate: false,
        shards: '3',
        stage: 'cover-aggregate',
      }),
    ).toEqual([
      {
        args: ['run', 'cover:aggregate', '--shards=3'],
        command: 'pnpm',
        id: 'cover-aggregate',
      },
    ])
  })

  it('parses one supported stage and its coverage shard', () => {
    expect(
      parseCiGateArgs(['--stage=cover-shard', '--shard=1/8', '--json']),
    ).toEqual({
      remote: false,
      shard: '1/8',
      stage: 'cover-shard',
    })
  })

  it('parses remote inspection separately', () => {
    expect(parseCiGateArgs(['--remote', '--branch=repair-source'])).toEqual({
      branch: 'repair-source',
      remote: true,
    })
  })

  it('allows remote inspection from CI', () => {
    expect(() =>
      validateCiGateInvocation(parseCiGateArgs(['--remote']), 'ci'),
    ).not.toThrow()
  })

  it('requires a stage for local execution in CI', () => {
    expect(() => validateCiGateInvocation(parseCiGateArgs([]), 'ci')).toThrow(
      '--stage=<stage>',
    )
    expect(() =>
      validateCiGateInvocation(parseCiGateArgs(['--stage=check']), 'ci'),
    ).not.toThrow()
    expect(() =>
      validateCiGateInvocation(parseCiGateArgs([]), 'local'),
    ).not.toThrow()
  })

  it.each([['--stage=unknown'], ['--stage=check', '--stage=test']])(
    'rejects invalid stage input',
    (...args) => {
      expect(() => parseCiGateArgs(args)).toThrow()
    },
  )

  it.each([
    ['--branch=main'],
    ['--remote', '--branch=main', '--branch=release'],
    ['--remote', '--stage=check'],
    ['--remote', '--quiet'],
    ['--remote', '--remote'],
    ['--verify-remote'],
    ['--quiet'],
    ['--stage=check', '--quiet'],
    ['--stage=cover-shard'],
    ['--stage=cover-aggregate'],
    ['--stage=check', '--shard=1/2'],
    ['--stage=cover-shard', '--shards=2'],
    ['--stage=cover-aggregate', '--shards=0'],
    ['--stage=cover-shard', '--shard=2/1'],
    ['--full'],
  ])('rejects invalid or obsolete gate flags', (...args) => {
    expect(() => parseCiGateArgs(args)).toThrow()
  })

  it('stops on the first failed phase and returns structured evidence', async () => {
    const calls: string[] = []
    const statuses: string[] = []
    const result = await runCiGatePlan(
      [
        { args: [], command: 'pnpm', id: 'first' },
        { args: [], command: 'pnpm', id: 'second' },
        { args: [], command: 'pnpm', id: 'third' },
      ],
      {
        onStatus: status => statuses.push(status),
        runner: {
          async run(phase) {
            calls.push(phase.id)
            return phase.id === 'second' ? 7 : 0
          },
        },
      },
    )

    expect(calls).toEqual(['first', 'second'])
    expect(result.exitCode).toBe(7)
    expect(result.data).toEqual({
      phases: [
        { args: [], command: 'pnpm', exitCode: 0, id: 'first' },
        { args: [], command: 'pnpm', exitCode: 7, id: 'second' },
      ],
    })
    expect(statuses).toEqual([
      '[ci:gates] 1/3 first: started.\n',
      '[ci:gates] 1/3 first: passed.\n',
      '[ci:gates] 2/3 second: started.\n',
      '[ci:gates] 2/3 second: failed.\n',
    ])
  })
})
