import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.mcpHookBypassPaths')

interface HookBypassMockState {
  repoRoot: string
  templateBaseDir: string
  setRoots?: ((repoRoot: string, templateBaseDir: string) => void) | undefined
}

const mockState: HookBypassMockState = {
  repoRoot: os.tmpdir(),
  templateBaseDir: os.tmpdir(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hook-bypass-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.mcpHookBypassPaths')]
          export let REPO_ROOT = state.repoRoot
          export let TEMPLATE_BASE_DIR = state.templateBaseDir
          state.setRoots = (repoRoot, templateBaseDir) => {
            REPO_ROOT = repoRoot
            TEMPLATE_BASE_DIR = templateBaseDir
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/mcp/vowen/hook-bypass.mts',
      ) &&
      specifier === '../../paths.mts'
    ) {
      return { shortCircuit: true, url: 'mock:hook-bypass-paths' }
    }
    return nextResolve(specifier, context)
  },
})

const { hookBypassGuidance } =
  await import('../../../../../.vowen/scripts/mcp/vowen/hook-bypass.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function writeHookReadme(root: string, hookName: string, body: string): void {
  const dir = path.join(root, '.claude', 'hooks', 'vowen', hookName)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'README.md'), body, 'utf8')
}

test('hookBypassGuidance validates non-empty string query', () => {
  for (const args of [{}, { query: 123 }, { query: '' }, { query: '   ' }]) {
    const result = hookBypassGuidance(args)
    assert.equal(result.isError, true)
    assert.equal(
      result.content[0]?.text,
      'Hook bypass lookup needs a guard name or blocked action as query.',
    )
  }
})

test('hookBypassGuidance handles missing or non-directory hooks root and non-matching query', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-bypass-empty-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.setRoots?.(dir, dir)

  // Missing hooks directory
  const missingResult = hookBypassGuidance({ query: 'guard' })
  assert.equal(missingResult.isError, undefined)
  assert.equal(
    missingResult.content[0]?.text,
    'No local Vowen hook bypass documentation matches "guard".',
  )

  // Hooks path exists as a file rather than a directory
  const hooksParent = path.join(dir, '.claude', 'hooks')
  mkdirSync(hooksParent, { recursive: true })
  writeFileSync(path.join(hooksParent, 'vowen'), 'not a directory', 'utf8')

  const fileRootResult = hookBypassGuidance({ query: '  guard  ' })
  assert.equal(
    fileRootResult.content[0]?.text,
    'No local Vowen hook bypass documentation matches "guard".',
  )
})

test('hookBypassGuidance extracts canonical phrases, sections, aliases, and ignores invalid entries', t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-bypass-repo-'))
  const templateDir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-hook-bypass-tmpl-'),
  )
  t.after(() => {
    rmSync(repoDir, { recursive: true, force: true })
    rmSync(templateDir, { recursive: true, force: true })
  })
  mockState.setRoots?.(repoDir, templateDir)

  const hooksDir = path.join(repoDir, '.claude', 'hooks', 'vowen')
  mkdirSync(hooksDir, { recursive: true })
  // Non-directory entry inside hooks/vowen
  writeFileSync(path.join(hooksDir, 'notes.txt'), 'ignore me', 'utf8')
  // Directory without README.md
  mkdirSync(path.join(hooksDir, 'no-readme'), { recursive: true })
  // Directory whose README.md is a directory instead of a file
  mkdirSync(path.join(hooksDir, 'dir-readme', 'README.md'), { recursive: true })
  // README with no bypass phrase
  writeHookReadme(
    repoDir,
    'no-phrase',
    '# Guard\n\nNo bypass documentation here.',
  )

  // 1. Canonical phrase explicitly marked + alias
  writeHookReadme(
    repoDir,
    'alpha-guard',
    [
      '# Alpha Guard',
      'Protects force push operations.',
      'Older note: Allow alpha-old bypass.',
      'Use canonical phrase `Allow alpha-force bypass` when approved.',
    ].join('\n'),
  )

  // 2. ## Bypass section followed by another heading
  writeHookReadme(
    repoDir,
    'beta-guard',
    [
      '# Beta Guard',
      'Mentioned early: Allow beta-legacy bypass.',
      '## Bypass',
      'Say Allow beta-push bypass to continue.',
      '## Other',
      'Ignore this section.',
    ].join('\n'),
  )

  // 3. ## Bypass section at end of file with no phrase inside section (falls back to phrases[0])
  writeHookReadme(
    repoDir,
    'gamma-guard',
    [
      '# Gamma Guard',
      'Use Allow gamma-edit bypass when needed.',
      '## Bypass',
      'Ask the maintainer first.',
    ].join('\n'),
  )

  // 4. No ## Bypass section at all (uses phrases[0])
  writeHookReadme(
    repoDir,
    'delta-guard',
    '# Delta Guard\n\nBlocks edits unless you say Allow delta-write bypass.',
  )

  // Template dir absent test first: should not fail
  const missingTemplate = path.join(templateDir, 'nonexistent-sub')
  mockState.setRoots?.(repoDir, missingTemplate)
  const alphaRes = hookBypassGuidance({ query: 'a alpha force' })
  const alphaText = alphaRes.content[0]?.text ?? ''
  assert.match(
    alphaText,
    /^alpha-guard: Allow alpha-force bypass; also documented: Allow alpha-old bypass/u,
  )
  assert.match(alphaText, /Lookup only; this does not authorize or bypass/u)

  // Now point to populated templateDir:
  // - duplicate name 'beta-guard' should be skipped in favor of repoDir
  // - unique 'epsilon-guard' from templateDir should be included
  mockState.setRoots?.(repoDir, templateDir)
  writeHookReadme(
    templateDir,
    'beta-guard',
    '# Template Beta\n\nAllow template-beta bypass.',
  )
  writeHookReadme(
    templateDir,
    'epsilon-guard',
    '# Epsilon Guard\n\nAllow epsilon-run bypass.',
  )

  const betaRes = hookBypassGuidance({ query: 'beta' })
  assert.match(betaRes.content[0]?.text ?? '', /Allow beta-push bypass/u)
  assert.doesNotMatch(
    betaRes.content[0]?.text ?? '',
    /Allow template-beta bypass/u,
  )

  const gammaRes = hookBypassGuidance({ query: 'gamma' })
  assert.match(gammaRes.content[0]?.text ?? '', /Allow gamma-edit bypass/u)

  const deltaRes = hookBypassGuidance({ query: 'delta' })
  assert.match(deltaRes.content[0]?.text ?? '', /Allow delta-write bypass/u)
  assert.doesNotMatch(deltaRes.content[0]?.text ?? '', /also documented:/u)

  const epsilonRes = hookBypassGuidance({ query: 'epsilon' })
  assert.match(
    epsilonRes.content[0]?.text ?? '',
    /epsilon-guard: Allow epsilon-run bypass/u,
  )
})

test('hookBypassGuidance ranks by score then name and caps results at 8', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-bypass-rank-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.setRoots?.(dir, dir)

  for (let i = 1; i <= 9; i += 1) {
    const pad = String(i).padStart(2, '0')
    const extra = i === 9 ? 'extra' : ''
    writeHookReadme(
      dir,
      `rule-${pad}`,
      `# Rule ${pad}\n\ncommon ${extra} Allow rule-${pad} bypass.`,
    )
  }

  const result = hookBypassGuidance({ query: 'common extra' })
  const text = result.content[0]?.text ?? ''
  const entries = text.split('\n\n').filter(block => block.startsWith('rule-'))

  assert.equal(entries.length, 8)
  // rule-09 matches both 'common' and 'extra' so it ranks first; rest sort alphabetically
  assert.match(entries[0]!, /^rule-09:/u)
  assert.match(entries[1]!, /^rule-01:/u)
  assert.match(entries[7]!, /^rule-07:/u)
})
