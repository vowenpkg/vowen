import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

export type BalancerSettings = Record<string, unknown>

export function settingsObject(value: unknown): BalancerSettings {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as BalancerSettings)
    : {}
}

export function isBalancerUrl(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false
  }
  try {
    const url = new URL(value)
    return (
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      url.port === '7778' &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

export function isBalancerHelper(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /scripts\/vowen\/ai\/balancer\/anthropic-key-command\.mts/.test(value)
  )
}

export function cleanClaudeRouting(
  settings: BalancerSettings,
  options: { managedModels?: ReadonlySet<string> | undefined } = {},
): BalancerSettings {
  const { managedModels = new Set<string>() } = {
    __proto__: null,
    ...options,
  } as typeof options
  const next = { ...settings }
  const env = { ...settingsObject(settings['env']) }
  if (env['ANTHROPIC_API_KEY'] === 'ai-balancer') {
    delete env['ANTHROPIC_API_KEY']
  }
  if (env['ANTHROPIC_AUTH_TOKEN'] === 'ai-balancer') {
    delete env['ANTHROPIC_AUTH_TOKEN']
  }
  const owned = ownsClaudeRouting(next, env)
  if (isBalancerHelper(next['apiKeyHelper'])) {
    delete next['apiKeyHelper']
  }
  if (
    isBalancerUrl(env['ANTHROPIC_BASE_URL']) ||
    (owned &&
      env['ANTHROPIC_BASE_URL'] === 'https://api.fireworks.ai/inference')
  ) {
    delete env['ANTHROPIC_BASE_URL']
    if (
      typeof env['ANTHROPIC_CUSTOM_HEADERS'] === 'string' &&
      /^X-Fireworks-Api-Key:/i.test(env['ANTHROPIC_CUSTOM_HEADERS'])
    ) {
      delete env['ANTHROPIC_CUSTOM_HEADERS']
    }
  }
  delete env['AI_BALANCER_PRIMARY_PROVIDER']
  cleanClaudeAliases(next, env, { owned, managedModels })
  if ('env' in settings || Object.keys(env).length) {
    next['env'] = env
  }
  return next
}

function ownsClaudeRouting(
  settings: BalancerSettings,
  env: BalancerSettings,
): boolean {
  const fireworks =
    env['ANTHROPIC_BASE_URL'] === 'https://api.fireworks.ai/inference' &&
    typeof env['ANTHROPIC_CUSTOM_HEADERS'] === 'string' &&
    env['ANTHROPIC_CUSTOM_HEADERS'].includes('HTTP-Referer: fireconnect/')
  return (
    isBalancerUrl(env['ANTHROPIC_BASE_URL']) ||
    fireworks ||
    typeof env['AI_BALANCER_PRIMARY_PROVIDER'] === 'string' ||
    isBalancerHelper(settings['apiKeyHelper'])
  )
}

function cleanClaudeAliases(
  next: BalancerSettings,
  env: BalancerSettings,
  config: { owned: boolean; managedModels: ReadonlySet<string> },
): void {
  const safeConfig = { __proto__: null, ...config }
  const { owned, managedModels } = safeConfig
  for (const [key, value] of Object.entries(env)) {
    // Match Claude's per-tier model key or its subagent model override.
    if (
      !/^(?:ANTHROPIC_DEFAULT_[A-Z]+_MODEL|CLAUDE_CODE_SUBAGENT_MODEL)$/.test(
        key,
      )
    ) {
      continue
    }
    if (typeof value !== 'string' || !managedModels.has(value)) {
      continue
    }
    const description = env[`${key}_DESCRIPTION`]
    if (
      !owned &&
      !(
        typeof description === 'string' &&
        /Fireworks|ai-balancer|Synthetic/.test(description)
      )
    ) {
      continue
    }
    delete env[key]
    delete env[`${key}_NAME`]
    delete env[`${key}_DESCRIPTION`]
  }
  const picker = settingsObject(next['modelPicker'])
  if (
    owned &&
    typeof next['model'] === 'string' &&
    managedModels.has(next['model']) &&
    !/^(?:claude-|sonnet$|opus$|haiku$|fable$)/.test(next['model'])
  ) {
    delete next['model']
  }
  if (Array.isArray(picker['options'])) {
    const options = picker['options'].filter(row => {
      const entry = settingsObject(row)
      return !(
        managedModels.has(String(entry['model'])) &&
        (owned ||
          (typeof entry['description'] === 'string' &&
            /Fireworks|ai-balancer|Synthetic/.test(entry['description'])))
      )
    })
    next['modelPicker'] = { ...picker, options }
  }
}

export function cleanOpenCodeRouting(
  settings: BalancerSettings,
  options: { removedProviders?: ReadonlySet<string> | undefined } = {},
): BalancerSettings {
  const { removedProviders = new Set<string>() } = {
    __proto__: null,
    ...options,
  } as typeof options
  const next = { ...settings }
  const removed = new Set(removedProviders)
  for (const key of ['provider', 'providers']) {
    if (!(key in next)) {
      continue
    }
    const providers = { ...settingsObject(next[key]) }
    for (const [name, value] of Object.entries(providers)) {
      const provider = { ...settingsObject(value) }
      for (const field of ['options', 'settings']) {
        const providerOptions = { ...settingsObject(provider[field]) }
        if (!isBalancerUrl(providerOptions['baseURL'])) {
          continue
        }
        if (name === 'ai-balancer' || name === 'socket-balancer') {
          delete providers[name]
          removed.add(name)
          break
        }
        delete providerOptions['baseURL']
        if (providerOptions['apiKey'] === 'ai-balancer') {
          delete providerOptions['apiKey']
        }
        provider[field] = providerOptions
        providers[name] = provider
      }
    }
    next[key] = providers
  }
  for (const key of ['model', 'small_model']) {
    const selection = next[key]
    const provider =
      typeof selection === 'string'
        ? selection.split('/')[0]
        : settingsObject(selection)['providerID']
    if (typeof provider === 'string' && removed.has(provider)) {
      delete next[key]
    }
  }
  return next
}

export function ownedOpenCodeProviders(
  settings: readonly BalancerSettings[],
): Set<string> {
  const providers: Record<string, unknown> = { __proto__: null }
  for (const config of settings) {
    const current = {
      ...settingsObject(config['provider']),
      ...settingsObject(config['providers']),
    }
    for (const [name, value] of Object.entries(current)) {
      const previous = settingsObject(providers[name])
      const provider = settingsObject(value)
      providers[name] = {
        ...previous,
        ...provider,
        options: {
          ...settingsObject(previous['options']),
          ...settingsObject(provider['options']),
        },
        settings: {
          ...settingsObject(previous['settings']),
          ...settingsObject(provider['settings']),
        },
      }
    }
  }
  const owned = new Set<string>()
  for (const [name, value] of Object.entries(providers)) {
    if (name !== 'ai-balancer' && name !== 'socket-balancer') {
      continue
    }
    const provider = settingsObject(value)
    if (
      isBalancerUrl(settingsObject(provider['settings'])['baseURL']) ||
      isBalancerUrl(settingsObject(provider['options'])['baseURL'])
    ) {
      owned.add(name)
    }
  }
  return owned
}

function stripLaunchJsonSyntax(
  source: string,
  pass: 'comments' | 'commas',
): string {
  // Consume complete quoted strings first, keeping comment-like text inside them literal.
  const comments = /"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g
  // The same string alternative protects commas inside strings; only commas before a closing delimiter match.
  const commas = /"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g
  return source.replace(pass === 'comments' ? comments : commas, token =>
    token.startsWith('"') ? token : ' ',
  )
}

export function parseLaunchJson(
  content: string,
  options: { comments?: boolean | undefined } = {},
): BalancerSettings {
  const { comments = false } = { __proto__: null, ...options } as typeof options
  const source = comments
    ? stripLaunchJsonSyntax(
        stripLaunchJsonSyntax(content, 'comments'),
        'commas',
      )
    : content
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    throw new SyntaxError(
      'Invalid settings JSON. Correct the configuration before launching.',
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Settings must be a JSON object')
  }
  return parsed as BalancerSettings
}

export function readLaunchSettings(
  file: string,
  options: { comments?: boolean | undefined } = {},
): BalancerSettings {
  if (!existsSync(file)) {
    return {}
  }
  try {
    return parseLaunchJson(readFileSync(file, 'utf8'), options)
  } catch (cause) {
    throw new Error(
      `Invalid settings at ${file}; expected a JSON object. Fix the settings before launching.`,
      { cause },
    )
  }
}

export function writeLaunchSettings(
  file: string,
  settings: BalancerSettings,
): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const scratch = `${file}.${process.pid}.tmp`
  writeFileSync(scratch, `${JSON.stringify(settings, null, 2)}\n`, {
    mode: 0o600,
  })
  renameSync(scratch, file)
}

export function repairLaunchSettings(
  files: ReadonlyArray<{ path: string; kind: 'claude' | 'opencode' }>,
  managedModels: ReadonlySet<string>,
): string[] {
  const documents = files
    .filter(file => existsSync(file.path))
    .map(file => ({
      __proto__: null,
      ...file,
      before: readLaunchSettings(file.path, {
        comments: file.kind === 'opencode',
      }),
    }))
  const removedProviders = ownedOpenCodeProviders(
    documents.filter(file => file.kind === 'opencode').map(file => file.before),
  )
  const changes = documents
    .map(file => {
      const { before } = file
      const after =
        file.kind === 'claude'
          ? cleanClaudeRouting(before, { managedModels })
          : cleanOpenCodeRouting(before, { removedProviders })
      return {
        __proto__: null,
        path: file.path,
        kind: file.kind,
        before,
        after,
      }
    })
    .filter(file => JSON.stringify(file.before) !== JSON.stringify(file.after))
  for (let i = 0, { length } = changes; i < length; i += 1) {
    const file = changes[i]!
    writeLaunchSettings(file.path, file.after)
  }
  return changes.map(file => file.path)
}
