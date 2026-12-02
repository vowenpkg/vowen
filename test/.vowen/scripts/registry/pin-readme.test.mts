import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface CaptureResult {
  code: number
  stdout: string
}

interface SharedMockState {
  calls: CaptureCall[]
  queue: CaptureResult[]
}

const MOCK_KEY = Symbol.for('vowen.test.pinReadmeMocks')
const mockState: SharedMockState = {
  calls: [],
  queue: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = new URL(
  '../../../../.vowen/scripts/registry/pin-readme.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pin-readme-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.pinReadmeMocks')]
          export async function runCapture(cmd, args, cwd) {
            state.calls.push({ cmd, args, cwd })
            return state.queue.shift() ?? { code: 1, stdout: '' }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === './shared.mts') {
      return { shortCircuit: true, url: 'mock:pin-readme-shared' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  pinReadmeAssets,
  readmeAssetRefs,
  resolveTagCommitSha,
  withPinnedReadme,
} = await import('../../../../.vowen/scripts/registry/pin-readme.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pin-readme-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('readmeAssetRefs extracts markdown and raw HTML src/srcset refs while ignoring code', () => {
  const readme = [
    '# Title',
    '',
    '![logo](assets/logo.svg)',
    '[docs-img](assets/diagram.png)',
    '[assets/dup.png](assets/dup.png)',
    '',
    '> Quote ![q](assets/quote.png)',
    '',
    '- Item ![li](assets/item.png)',
    '',
    '| Col |',
    '| --- |',
    '| ![cell](assets/cell.png) |',
    '',
    '<picture><source srcset="assets/dark.png" media="(prefers-color-scheme: dark)"><img src="assets/light.png" alt="assets/ignored.png"></picture>',
    '<a href="assets/not-pinned.png">link</a>',
    '',
    'Inline `![code](assets/inline.png)` and `<img src="assets/inline.png">`.',
    '',
    '```md',
    '![fenced](assets/fenced.png)',
    '<img src="assets/fenced.png">',
    '[fenced-def]: assets/fenced.png',
    '```',
    '',
    '[badge]: assets/badge.svg',
    '',
  ].join('\n')

  const refs = readmeAssetRefs(readme)
  assert.deepEqual(
    refs.map(r => r.value),
    [
      'assets/logo.svg',
      'assets/diagram.png',
      'assets/dup.png',
      'assets/quote.png',
      'assets/item.png',
      'assets/cell.png',
      'assets/dark.png',
      'assets/light.png',
      'assets/badge.svg',
    ],
  )
  for (const ref of refs) {
    assert.equal(
      readme.slice(ref.offset, ref.offset + ref.value.length),
      ref.value,
    )
  }
})

test('pinReadmeAssets pins relative and same-repo HEAD refs idempotently', () => {
  const slug = 'example-org/vowen-lib'
  const ref = 'v1.2.3'
  const input = [
    '![rel](assets/logo.svg)',
    `![head](https://raw.githubusercontent.com/${slug}/HEAD/assets/head.svg)`,
    '![other](https://raw.githubusercontent.com/other-org/other-repo/HEAD/assets/other.svg)',
    '![external](https://example.invalid/assets/ext.svg)',
    `![pinned](https://raw.githubusercontent.com/${slug}/${ref}/assets/already.svg)`,
    '<picture><source srcset="assets/dark.png"><img src="https://raw.githubusercontent.com/example-org/vowen-lib/HEAD/assets/light.png"></picture>',
    '`assets/inline-code.png`',
    '',
    '```',
    `https://raw.githubusercontent.com/${slug}/HEAD/assets/fenced.svg`,
    '```',
    '',
    '[def]: assets/def.svg',
    '',
  ].join('\n')

  const expected = [
    `![rel](https://raw.githubusercontent.com/${slug}/${ref}/assets/logo.svg)`,
    `![head](https://raw.githubusercontent.com/${slug}/${ref}/assets/head.svg)`,
    '![other](https://raw.githubusercontent.com/other-org/other-repo/HEAD/assets/other.svg)',
    '![external](https://example.invalid/assets/ext.svg)',
    `![pinned](https://raw.githubusercontent.com/${slug}/${ref}/assets/already.svg)`,
    `<picture><source srcset="https://raw.githubusercontent.com/${slug}/${ref}/assets/dark.png"><img src="https://raw.githubusercontent.com/${slug}/${ref}/assets/light.png"></picture>`,
    '`assets/inline-code.png`',
    '',
    '```',
    `https://raw.githubusercontent.com/${slug}/HEAD/assets/fenced.svg`,
    '```',
    '',
    `[def]: https://raw.githubusercontent.com/${slug}/${ref}/assets/def.svg`,
    '',
  ].join('\n')

  const once = pinReadmeAssets(input, slug, ref)
  assert.equal(once, expected)
  assert.equal(pinReadmeAssets(once, slug, ref), once)
})

test('resolveTagCommitSha verifies tag existence and peels to a 40-char commit sha', async () => {
  mockState.calls.length = 0
  mockState.queue.length = 0

  mockState.queue.push({ code: 1, stdout: '' })
  assert.equal(await resolveTagCommitSha('/repo', 'v1.0.0'), undefined)
  assert.equal(mockState.calls.length, 1)
  assert.deepEqual(mockState.calls[0], {
    cmd: 'git',
    args: ['show-ref', '--tags', '--verify', '--quiet', 'refs/tags/v1.0.0'],
    cwd: '/repo',
  })

  mockState.calls.length = 0
  mockState.queue.push({ code: 0, stdout: '' }, { code: 1, stdout: '' })
  assert.equal(await resolveTagCommitSha('/repo', 'v1.0.1'), undefined)
  assert.equal(mockState.calls.length, 2)

  mockState.calls.length = 0
  mockState.queue.push(
    { code: 0, stdout: '' },
    { code: 0, stdout: 'not-a-valid-sha\n' },
  )
  assert.equal(await resolveTagCommitSha('/repo', 'v1.0.2'), undefined)

  const sha = '0123456789abcdef0123456789abcdef01234567'
  mockState.calls.length = 0
  mockState.queue.push(
    { code: 0, stdout: '' },
    { code: 0, stdout: `  ${sha}\n` },
  )
  assert.equal(await resolveTagCommitSha('/repo', 'v1.0.3'), sha)
  assert.deepEqual(mockState.calls[1], {
    cmd: 'git',
    args: ['rev-list', '-n1', 'v1.0.3'],
    cwd: '/repo',
  })
})

test('withPinnedReadme skips when repository has no GitHub slug or README is absent', async t => {
  const dir = makeTempDir(t)
  writeFileSync(path.join(dir, 'README.md'), '![a](assets/a.png)\n')

  const noRepoPinned = await withPinnedReadme(
    { repository: undefined, rootPath: dir, version: '1.0.0' },
    async pinned => pinned,
  )
  assert.equal(noRepoPinned, false)

  const nonGhPinned = await withPinnedReadme(
    {
      repository: 'https://gitlab.com/org/repo',
      rootPath: dir,
      version: '1.0.0',
    },
    async pinned => pinned,
  )
  assert.equal(nonGhPinned, false)

  const missingReadme = await withPinnedReadme(
    {
      readmePath: 'MISSING.md',
      repository: { url: 'git+https://github.com/org/repo.git' },
      rootPath: dir,
      version: '1.0.0',
    },
    async pinned => pinned,
  )
  assert.equal(missingReadme, false)
})

test('withPinnedReadme skips write churn when README has no pinnable refs', async t => {
  const dir = makeTempDir(t)
  const readmePath = path.join(dir, 'README.md')
  const content = '# Plain README\n\nNo assets here.\n'
  writeFileSync(readmePath, content)

  const result = await withPinnedReadme(
    {
      repository: 'org/repo',
      resolveTagSha: async () => undefined,
      rootPath: dir,
      version: '1.0.0',
    },
    async pinned => {
      assert.equal(pinned, false)
      return 'ok'
    },
  )
  assert.equal(result, 'ok')
  assert.equal(readFileSync(readmePath, 'utf8'), content)
})

test('withPinnedReadme rejects mismatched release tag commit without touching README', async t => {
  const dir = makeTempDir(t)
  const readmePath = path.join(dir, 'README.md')
  const original = '![logo](assets/logo.png)\n'
  writeFileSync(readmePath, original)

  const actualSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const expectedSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

  await assert.rejects(
    () =>
      withPinnedReadme(
        {
          expectedCommitSha: expectedSha,
          repository: 'org/repo',
          resolveTagSha: async () => actualSha,
          rootPath: dir,
          version: '2.0.0',
        },
        async () => {
          assert.fail('fn should not run on tag mismatch')
        },
      ),
    /Release tag mismatch while pinning README/,
  )
  assert.equal(readFileSync(readmePath, 'utf8'), original)
})

test('withPinnedReadme pins during callback, restores on return and throw, and preserves mirror lock', async t => {
  const dir = makeTempDir(t)
  const subDir = path.join(dir, 'packages', 'pkg')
  mkdirSync(subDir, { recursive: true })
  const readmePath = path.join(subDir, 'README.md')
  const original = '![logo](assets/logo.png)\n'
  writeFileSync(readmePath, original)
  chmodSync(readmePath, 0o444)

  const expectedSha = 'cccccccccccccccccccccccccccccccccccccccc'
  mockState.calls.length = 0
  mockState.queue.length = 0
  mockState.queue.push(
    { code: 0, stdout: '' },
    { code: 0, stdout: `${expectedSha}\n` },
  )

  let insideContent = ''
  const value = await withPinnedReadme(
    {
      expectedCommitSha: expectedSha,
      readmePath: path.join('packages', 'pkg', 'README.md'),
      repository: { url: 'https://github.com/example-org/example-repo.git' },
      rootPath: dir,
      version: '1.4.0',
    },
    async pinned => {
      assert.equal(pinned, true)
      insideContent = readFileSync(readmePath, 'utf8')
      return 42
    },
  )

  assert.equal(value, 42)
  assert.equal(
    insideContent,
    '![logo](https://raw.githubusercontent.com/example-org/example-repo/v1.4.0/assets/logo.png)\n',
  )
  assert.equal(readFileSync(readmePath, 'utf8'), original)
  assert.equal(statSync(readmePath).mode & 0o777, 0o444)
  assert.equal(mockState.calls.length, 2)

  // Restore even if the callback throws.
  await assert.rejects(
    () =>
      withPinnedReadme(
        {
          readmePath: path.join('packages', 'pkg', 'README.md'),
          repository: 'example-org/example-repo',
          resolveTagSha: async () => undefined,
          rootPath: dir,
          version: '1.4.1',
        },
        async pinned => {
          assert.equal(pinned, true)
          throw new Error('pack failed')
        },
      ),
    /pack failed/,
  )
  assert.equal(readFileSync(readmePath, 'utf8'), original)
  chmodSync(readmePath, 0o644)
})
