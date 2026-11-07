import path from 'node:path'

import { createVitest } from 'vitest/node'
import type { CliOptions, TestSpecification } from 'vitest/node'

import { shardTestIdentity } from './paths.mts'
import type { ShardTestIdentity } from './paths.mts'

export async function discoverShardTests(config: {
  root: string
  configFile: string
  lane: string
  suite: string
  vitestOptions?: CliOptions | undefined
  filters?: string[] | undefined
}): Promise<{ all: ShardTestIdentity[]; assigned: ShardTestIdentity[] }> {
  const context = await createVitest({
    ...config.vitestOptions,
    root: config.root,
    config: path.resolve(config.root, config.configFile),
    watch: false,
  })
  function identity(specification: TestSpecification): ShardTestIdentity {
    return shardTestIdentity({
      root: config.root,
      lane: config.lane,
      suite: config.suite,
      project: specification.project.name,
      pool: specification.pool,
      file: specification.moduleId,
    })
  }
  try {
    const specifications = await context.globTestSpecifications(config.filters)
    const assigned = context.config.shard
      ? await new context.config.sequence.sequencer(context).shard(
          specifications,
        )
      : specifications
    return {
      all: specifications.map(identity),
      assigned: assigned.map(identity),
    }
  } finally {
    await context.close()
  }
}
