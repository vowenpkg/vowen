import { afterEach, describe, expect, it, vi } from 'vitest'

import { getDefaultLogger } from '../../../../../../../../packages/ai/catalog/skills/vowen/shared/scripts/runtime.mts'

describe('Vowen skill logger', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps plain logs on stdout and semantic messages on stderr', () => {
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    const logger = getDefaultLogger()

    logger.log('plain %s', 'output')
    logger.success('complete')

    expect(stdout).toHaveBeenCalledWith('plain output')
    expect(stderr).toHaveBeenCalledWith('✔ complete')
  })

  it('indents grouped output and restores indentation at group end', () => {
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    const logger = getDefaultLogger()

    logger.group().log('nested').groupEnd().log('root')

    expect(stdout).toHaveBeenCalledWith('  nested')
    expect(stdout).toHaveBeenCalledWith('root')
  })
})
