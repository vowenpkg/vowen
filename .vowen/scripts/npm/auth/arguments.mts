export function npmAuthUsage(): string {
  return [
    'Usage: npm-auth [--browser-id <id>] [status | login | <npm operation> [args...]]',
    '',
    'The ONE npm auth entry. Credential fallbacks, first live win:',
    '  1. the ambient npm/pnpm config (CI injection, prior login),',
    '  2. the vowen keychain slot,',
    '  3. 1Password via VOWEN_NPM_1PASSWORD_REF,',
    '  4. the npm CLI web-login flow, driven through a PTY when needed.',
    '',
    '  status        report the resolved credential, no side effects',
    '  login         resolve or mint a credential; keychain-backed',
    '  --browser-id  select a browser by its bridge ID for web auth',
    '  <operation>   any other npm write op runs under the PTY wrapper',
    '',
    '',
    'Auth-gated operations: access, deprecate, dist-tag, login, owner, publish, trust, unpublish.',
    '',
    'A minted token is stored in the keychain and synced across npm + pnpm. Passes straight',
    'through to npm when a real TTY is present or when --otp=<code> is already supplied.',
  ].join('\n')
}

export function parseNpmAuthArgs(args: readonly string[]): {
  browserId: string | undefined
  argv: string[]
} {
  const browserIdValues: string[] = []
  const argv: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!
    if (argument === '--browser-id') {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) {
        throw new Error(
          'npm:auth --browser-id requires one non-empty browser ID.',
        )
      }
      browserIdValues.push(value)
      index += 1
    } else if (argument.startsWith('--browser-id=')) {
      browserIdValues.push(argument.slice('--browser-id='.length))
    } else {
      argv.push(argument)
    }
  }
  if (
    browserIdValues.length > 1 ||
    browserIdValues.some(value => !value.trim())
  ) {
    throw new Error('npm:auth accepts one non-empty --browser-id value.')
  }
  return { browserId: browserIdValues[0], argv }
}
