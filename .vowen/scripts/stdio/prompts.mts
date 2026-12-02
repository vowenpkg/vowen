import { createInterface } from 'node:readline/promises'
import process from 'node:process'

interface ConfirmConfig {
  readonly message: string
  readonly default?: boolean
}

interface SelectChoice<T> {
  readonly name: string
  readonly value: T
  readonly description?: string
}

interface SelectConfig<T> {
  readonly message: string
  readonly choices: ReadonlyArray<SelectChoice<T>>
  readonly default?: T
  readonly pageSize?: number
}

export async function confirm(
  config: ConfirmConfig,
): Promise<boolean | undefined> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return undefined
  }
  const suffix =
    config.default === undefined
      ? ' (y/N) '
      : config.default
        ? ' (Y/n) '
        : ' (y/N) '
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const answer = (await rl.question(`${config.message}${suffix}`))
      .trim()
      .toLowerCase()
    if (!answer) {
      return config.default ?? false
    }
    return answer === 'y' || answer === 'yes'
  } finally {
    rl.close()
  }
}

export async function select<T>(
  config: SelectConfig<T>,
): Promise<T | undefined> {
  if (
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    config.choices.length === 0
  ) {
    return undefined
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const selected = config.choices.findIndex(choice =>
      Object.is(choice.value, config.default),
    )
    const defaultIndex = selected >= 0 ? selected : 0
    for (let index = 0; index < config.choices.length; index += 1) {
      const choice = config.choices[index]!
      process.stdout.write(
        `${index + 1}) ${index === defaultIndex ? '* ' : ''}${choice.name}${choice.description ? ` — ${choice.description}` : ''}\n`,
      )
    }
    const answer = (
      await rl.question(
        `${config.message} [1-${config.choices.length}, default ${defaultIndex + 1}] `,
      )
    ).trim()
    if (!answer) {
      return config.choices[defaultIndex]!.value
    }
    if (/^(?:q|quit|cancel)$/iu.test(answer)) {
      return undefined
    }
    const index = Number(answer) - 1
    return Number.isInteger(index) &&
      index >= 0 &&
      index < config.choices.length
      ? config.choices[index]!.value
      : undefined
  } finally {
    rl.close()
  }
}
