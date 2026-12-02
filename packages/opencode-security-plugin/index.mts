import { scanner as defaultScanner } from '@vowen/security-scanner-core'

const PACKAGE_MANAGERS = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'vlt',
  'aube',
  'zpm',
])
const INSTALL_COMMANDS = new Set(['install', 'i', 'add'])
const VALUE_FLAGS = new Set([
  '-C',
  '-F',
  '--cache',
  '--config',
  '--cwd',
  '--filter',
  '--prefix',
  '--registry',
  '--store-dir',
  '--tag',
  '--workspace',
])
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/u
const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u
const EXACT_SEMVER_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u

export const LEXER_STATE = Object.freeze({
  NORMAL: 'normal',
  ESCAPE: 'escape',
  SINGLE_QUOTE: 'single_quote',
  DOUBLE_QUOTE: 'double_quote',
  DOUBLE_QUOTE_ESCAPE: 'double_quote_escape',
})

const SEGMENT_SEPARATORS = new Set(['\n', ';', '|', '&'])
const QUOTE_STATE_BY_CHAR = new Map([
  ["'", LEXER_STATE.SINGLE_QUOTE],
  ['"', LEXER_STATE.DOUBLE_QUOTE],
])
const ESCAPE_STATES = new Set([
  LEXER_STATE.ESCAPE,
  LEXER_STATE.DOUBLE_QUOTE_ESCAPE,
])

/**
 * Split a shell command string into token arrays per command segment.
 *
 * @param {string} command Shell command string to tokenize.
 *
 * @returns {string[][]} Tokenized command segments.
 */
export function splitShellSegments(command) {
  const segments = []
  let tokens = []
  let current
  let state = LEXER_STATE.NORMAL

  const appendToken = value => {
    current = (current ?? '') + value
  }

  const flushToken = () => {
    if (current !== undefined) {
      tokens.push(current)
      current = undefined
    }
  }

  const flushSegment = () => {
    flushToken()
    if (tokens.length > 0) {
      segments.push(tokens)
      tokens = []
    }
  }

  for (const ch of command) {
    switch (state) {
      case LEXER_STATE.NORMAL: {
        const quoteState = QUOTE_STATE_BY_CHAR.get(ch)
        if (ch === '\\') {
          state = LEXER_STATE.ESCAPE
        } else if (quoteState) {
          appendToken('')
          state = quoteState
        } else if (SEGMENT_SEPARATORS.has(ch)) {
          flushSegment()
        } else if (/\s/u.test(ch)) {
          flushToken()
        } else {
          appendToken(ch)
        }
        break
      }
      case LEXER_STATE.ESCAPE: {
        appendToken(ch)
        state = LEXER_STATE.NORMAL
        break
      }
      case LEXER_STATE.SINGLE_QUOTE: {
        if (ch === "'") {
          state = LEXER_STATE.NORMAL
        } else {
          appendToken(ch)
        }
        break
      }
      case LEXER_STATE.DOUBLE_QUOTE: {
        if (ch === '"') {
          state = LEXER_STATE.NORMAL
        } else if (ch === '\\') {
          state = LEXER_STATE.DOUBLE_QUOTE_ESCAPE
        } else {
          appendToken(ch)
        }
        break
      }
      case LEXER_STATE.DOUBLE_QUOTE_ESCAPE: {
        appendToken(ch)
        state = LEXER_STATE.DOUBLE_QUOTE
        break
      }
    }
  }

  if (ESCAPE_STATES.has(state)) {
    appendToken('\\')
  }
  flushSegment()
  return segments
}

function parsePinnedPackageSpec(token) {
  if (
    !token ||
    token.startsWith('-') ||
    token.startsWith('.') ||
    token.startsWith('/') ||
    token.startsWith('~') ||
    token.includes(':') ||
    token.includes('\\')
  ) {
    return undefined
  }
  const atIndex = token.lastIndexOf('@')
  if (atIndex <= 0) {
    return undefined
  }
  const name = token.slice(0, atIndex)
  const version = token.slice(atIndex + 1)
  if (!NPM_NAME_RE.test(name) || !EXACT_SEMVER_RE.test(version)) {
    return undefined
  }
  return { name, version }
}

function commandBasename(token) {
  const slashIndex = token.lastIndexOf('/')
  return slashIndex === -1 ? token : token.slice(slashIndex + 1)
}

function extractSegmentPackages(tokens) {
  let index = 0
  while (index < tokens.length && ENV_ASSIGNMENT_RE.test(tokens[index])) {
    index += 1
  }
  if (index >= tokens.length) {
    return []
  }
  const manager = commandBasename(tokens[index])
  if (!PACKAGE_MANAGERS.has(manager)) {
    return []
  }
  index += 1
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const flag = tokens[index]
    index += VALUE_FLAGS.has(flag) ? 2 : 1
  }
  const subcommand = tokens[index]
  if (!INSTALL_COMMANDS.has(subcommand)) {
    return []
  }
  const packages = []
  for (let argIndex = index + 1; argIndex < tokens.length; argIndex += 1) {
    const token = tokens[argIndex]
    if (token === '--') {
      continue
    }
    if (token.startsWith('-')) {
      if (VALUE_FLAGS.has(token)) {
        argIndex += 1
      }
      continue
    }
    const spec = parsePinnedPackageSpec(token)
    if (spec) {
      packages.push(spec)
    }
  }
  return packages
}

/**
 * Extract pinned npm package specifications from shell install commands.
 *
 * @param {string} command Shell command string to inspect.
 *
 * @returns {{ name: string; version: string }[]} Pinned package specs.
 */
export function extractInstallPackages(command) {
  if (typeof command !== 'string' || command.trim() === '') {
    return []
  }
  const seen = new Set()
  const packages = []
  for (const segment of splitShellSegments(command)) {
    for (const pkg of extractSegmentPackages(segment)) {
      const key = `${pkg.name}\0${pkg.version}`
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      packages.push(pkg)
    }
  }
  return packages
}

/**
 * Create an OpenCode plugin that scans pinned package installs before shell
 * execution.
 *
 * @param {{
 *   scanner?: {
 *     scan: (input: {
 *       packages: { name: string; version: string }[]
 *     }) => Promise<
 *       { level?: string; package?: string; description?: string }[]
 *     >
 *   }
 * }} [options]
 *   Plugin configuration options.
 *
 * @returns {{
 *   'tool.execute.before': (
 *     input: { tool?: string; args?: { command?: string } },
 *     output: { args?: { command?: string } },
 *   ) => Promise<void>
 * }}
 *   OpenCode plugin hooks.
 */
export function createOpencodeSecurityPlugin(options = {}) {
  const scanner = options?.scanner ?? defaultScanner
  return {
    'tool.execute.before': async (input, output) => {
      if (input?.tool !== 'bash' && input?.tool !== 'shell') {
        return
      }
      const command = output?.args?.command ?? input?.args?.command
      const packages = extractInstallPackages(command)
      if (packages.length === 0) {
        return
      }
      const advisories = await scanner.scan({ packages })
      const fatal = Array.isArray(advisories)
        ? advisories.filter(advisory => advisory?.level === 'fatal')
        : []
      if (fatal.length === 0) {
        return
      }
      const details = fatal
        .map(advisory => `${advisory.package}: ${advisory.description}`)
        .join('\n')
      throw new Error(
        `Vowen security scanner blocked package installation:\n${details}`,
      )
    },
  }
}

/**
 * OpenCode plugin factory using the default Vowen security scanner.
 *
 * @returns {Promise<ReturnType<typeof createOpencodeSecurityPlugin>>} OpenCode
 *   plugin instance.
 */
export async function VowenSecurityPlugin() {
  return createOpencodeSecurityPlugin()
}
