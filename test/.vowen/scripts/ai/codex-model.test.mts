import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

const defaultCodexHome = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-codex-model-home-'),
)
;(globalThis as Record<PropertyKey, unknown>)[
  Symbol.for('vowen.codex-model.test.home')
] = defaultCodexHome

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/codex-model.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const MOCK_QUERY = '?codex-model-mock=1'

const WRAPPER_SOURCE = `
export const CODEX_HOME = globalThis[Symbol.for('vowen.codex-model.test.home')]
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PATHS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  CODEX_MODELS,
  codexConfigPath,
  parseCodexModel,
  readCodexModel,
  withCodexModel,
  writeCodexModel,
} = await import('../../../../.vowen/scripts/ai/codex-model.mts')

describe('codex-model', () => {
  after(() => {
    rmSync(defaultCodexHome, { recursive: true, force: true })
  })

  it('exports CODEX_MODELS and resolves config.toml path', () => {
    assert.deepEqual(CODEX_MODELS, ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6-sol'])
    assert.equal(codexConfigPath(), path.join(defaultCodexHome, 'config.toml'))
    assert.equal(
      codexConfigPath('/custom/codex'),
      path.join('/custom/codex', 'config.toml'),
    )
  })

  it('parses only a top-level model before the first table header', () => {
    assert.equal(
      parseCodexModel(
        '# comment\r\nmodel = "gpt-6-luna"\r\n[mcp]\r\nmodel = "other"\r\n',
      ),
      'gpt-6-luna',
    )
    assert.equal(parseCodexModel("  model='gpt-6-sol'  \n"), 'gpt-6-sol')
    assert.equal(
      parseCodexModel('[profiles.default]\nmodel = "gpt-6-luna"\n'),
      undefined,
    )
    assert.equal(parseCodexModel('model = ""\n'), undefined)
    assert.equal(parseCodexModel('reasoning_effort = "high"\n'), undefined)
  })

  it('reads model from explicit and default config paths', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codex-read-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const configFile = path.join(dir, 'config.toml')
    assert.equal(readCodexModel(configFile), undefined)

    writeFileSync(configFile, 'model = "gpt-6.1-terra"\n', 'utf8')
    assert.equal(readCodexModel(configFile), 'gpt-6.1-terra')

    rmSync(path.join(defaultCodexHome, 'config.toml'), { force: true })
    assert.equal(readCodexModel(), undefined)
    writeFileSync(
      path.join(defaultCodexHome, 'config.toml'),
      'model = "gpt-6-sol"\n',
      'utf8',
    )
    assert.equal(readCodexModel(), 'gpt-6-sol')
  })

  it('splices top-level model while preserving quote style and table sections', () => {
    const doubleQuoted = [
      '# header',
      'model = "gpt-6-luna"',
      '',
      '[profiles.fast]',
      'model = "keep-nested"',
      '',
    ].join('\n')
    assert.equal(
      withCodexModel(doubleQuoted, 'gpt-6.1-terra'),
      doubleQuoted.replace('model = "gpt-6-luna"', 'model = "gpt-6.1-terra"'),
    )

    const singleQuoted = "model = 'gpt-6-luna'\n[mcp]\nmodel = 'keep'\n"
    assert.equal(
      withCodexModel(singleQuoted, 'gpt-6-sol'),
      "model = 'gpt-6-sol'\n[mcp]\nmodel = 'keep'\n",
    )

    assert.equal(
      withCodexModel('model = ""\n', 'gpt-6-luna'),
      'model = "gpt-6-luna"\n',
    )
    assert.equal(
      withCodexModel('[profiles.fast]\nmodel = "gpt-6-luna"\n', 'gpt-6-sol'),
      undefined,
    )
  })

  it('writes updated config atomically and returns false for no-ops or errors', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codex-write-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const configFile = path.join(dir, 'config.toml')
    assert.equal(writeCodexModel('gpt-6-luna', configFile), false)

    writeFileSync(configFile, '[section]\nmodel = "gpt-6-luna"\n', 'utf8')
    assert.equal(writeCodexModel('gpt-6-sol', configFile), false)

    writeFileSync(
      configFile,
      'model = "gpt-6-luna"\n[section]\nmodel = "keep"\n',
      'utf8',
    )
    assert.equal(writeCodexModel('gpt-6-luna', configFile), false)
    assert.equal(writeCodexModel('gpt-6-sol', configFile), true)
    assert.equal(
      readFileSync(configFile, 'utf8'),
      'model = "gpt-6-sol"\n[section]\nmodel = "keep"\n',
    )

    writeFileSync(
      path.join(defaultCodexHome, 'config.toml'),
      'model = "gpt-6-luna"\n',
      'utf8',
    )
    assert.equal(writeCodexModel('gpt-6.1-terra'), true)
    assert.equal(readCodexModel(), 'gpt-6.1-terra')

    mkdirSync(`${configFile}.${process.pid}.tmp`)
    assert.equal(writeCodexModel('gpt-6-luna', configFile), false)
  })
})
