import process from 'node:process'

import { describe, expect, it } from 'vitest'

import { runApplePrivateCommand } from './util.mts'

describe('runApplePrivateCommand', () => {
  it('ends stdin and reports successful exits', async () => {
    const result = await runApplePrivateCommand(
      process.execPath,
      ['-e', 'process.stdin.on("end", () => process.exit(0))'],
      process.cwd(),
    )

    expect(result).toEqual({ code: 0, stdout: '' })
  })

  it('passes input and maps failed exits to code 1', async () => {
    const result = await runApplePrivateCommand(
      process.execPath,
      [
        '-e',
        'let input = ""; process.stdin.on("data", chunk => input += chunk); process.stdin.on("end", () => process.exit(input === "hello" ? 0 : 7))',
      ],
      process.cwd(),
      { input: 'hello' },
    )

    expect(result).toEqual({ code: 0, stdout: '' })

    const failed = await runApplePrivateCommand(
      process.execPath,
      ['-e', 'process.exit(7)'],
      process.cwd(),
    )

    expect(failed).toEqual({ code: 1, stdout: '' })
  })
})
