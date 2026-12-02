import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'

interface CatalogHoldMock {
  readonly heldAt: string
  readonly reason: string
  readonly releaseWhen: string
}

const holdsMap = new Map<string, CatalogHoldMock>()
const MOCK_KEY = Symbol.for('vowen.test.vowenPins.catalogHolds')
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = holdsMap

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vowen-pins-catalog-holds') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const holds = globalThis[Symbol.for('vowen.test.vowenPins.catalogHolds')]
          export function getCatalogHold(name) {
            return holds.get(name)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/update/vowen-pins.mts') &&
      specifier === '../constants/catalog-holds.mts'
    ) {
      return { shortCircuit: true, url: 'mock:vowen-pins-catalog-holds' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  applyOverridePinLockstep,
  applyVowenPinLockstep,
  isHeldBackPin,
  isNewerPin,
  isVowenTemplateOwned,
  parseOverridePinLiterals,
  parseWorkspaceBlock,
  pinnedVersionOf,
  planOverridePinMirror,
  planVowenPinMirror,
  rewriteBlockPin,
  rewriteOverridePinLiteral,
} = await import('../../../../.vowen/scripts/update/vowen-pins.mts')

afterEach(() => {
  holdsMap.clear()
})

after(() => {
  hooks.deregister()
})

describe('vowen-pins', () => {
  describe('parseWorkspaceBlock', () => {
    it('parses quoted/unquoted entries, skips comments and blank lines, and stops at next top-level key', () => {
      const yaml = [
        'packages:',
        "  - 'packages/*'",
        '',
        'overrides:  ',
        '  # section one',
        "  'svgo': 3.3.2 # inline comment",
        '  vite: "5.4.11"',
        '',
        '  # section two after blank line',
        "  '@scope/pkg': 'npm:@scope/fork@1.2.3'",
        '  - not-a-kv-entry',
        'catalog:',
        '  other: 9.9.9',
      ].join('\r\n')

      const parsed = parseWorkspaceBlock(yaml, 'overrides')
      assert.deepEqual(
        [...parsed.entries()],
        [
          ['svgo', '3.3.2'],
          ['vite', '5.4.11'],
          ['@scope/pkg', 'npm:@scope/fork@1.2.3'],
        ],
      )
      assert.equal(parseWorkspaceBlock(yaml, 'missing').size, 0)
    })
  })

  describe('pinnedVersionOf', () => {
    it('extracts bare semver and npm alias versions and rejects non-versions', () => {
      assert.equal(pinnedVersionOf('1.2.3'), '1.2.3')
      assert.equal(pinnedVersionOf('2.0.0-next.4'), '2.0.0-next.4')
      assert.equal(pinnedVersionOf('npm:foo@1.2.3'), '1.2.3')
      assert.equal(pinnedVersionOf('npm:@scope/foo@4.5.6'), '4.5.6')
      assert.equal(pinnedVersionOf('npm:foo@^1.2.3'), undefined)
      assert.equal(pinnedVersionOf('catalog:'), undefined)
      assert.equal(pinnedVersionOf('workspace:*'), undefined)
      assert.equal(pinnedVersionOf('^1.2.3'), undefined)
    })
  })

  describe('isVowenTemplateOwned', () => {
    const canonical = [
      'catalog:',
      '  in-main: 1.0.0',
      '',
      'catalogOptional:',
      '  in-optional: 2.0.0',
    ].join('\n')

    it('detects pins in catalog and catalogOptional and returns false otherwise', () => {
      assert.equal(isVowenTemplateOwned('in-main', canonical), true)
      assert.equal(isVowenTemplateOwned('in-optional', canonical), true)
      assert.equal(isVowenTemplateOwned('repo-only', canonical), false)
    })
  })

  describe('isNewerPin', () => {
    it('compares extractable versions and returns undefined when either side is unversioned', () => {
      assert.equal(isNewerPin('1.1.0', '1.0.0'), true)
      assert.equal(isNewerPin('npm:a@2.0.0', '1.9.0'), true)
      assert.equal(isNewerPin('1.0.0', '1.0.0'), false)
      assert.equal(isNewerPin('0.9.0', '1.0.0'), false)
      assert.equal(isNewerPin('catalog:', '1.0.0'), undefined)
      assert.equal(isNewerPin('1.0.0', 'workspace:*'), undefined)
    })
  })

  describe('isHeldBackPin', () => {
    it('respects declared holds and ignores unheld or unversioned pins', () => {
      assert.equal(isHeldBackPin('nock', '15.0.0'), false)

      holdsMap.set('nock', {
        heldAt: '14.0.17',
        reason: 'v15 broken',
        releaseWhen: 'v15 fixed',
      })
      assert.equal(isHeldBackPin('nock', '15.0.0'), true)
      assert.equal(isHeldBackPin('nock', '14.0.17'), false)
      assert.equal(isHeldBackPin('nock', '14.0.16'), false)
      assert.equal(isHeldBackPin('nock', 'catalog:'), false)
    })
  })

  describe('planVowenPinMirror', () => {
    it('plans mirrors and classifies held, not-newer, and unversioned skips across catalog and catalogOptional', () => {
      holdsMap.set('held-pkg', {
        heldAt: '2.0.0',
        reason: 'broken 3.x',
        releaseWhen: '3.1.0 lands',
      })

      const live = [
        'catalog:',
        '  same: 1.0.0',
        '  bumped: 1.2.0',
        '  downgraded: 0.9.0',
        '  unversioned: catalog:',
        '  held-pkg: 3.0.0',
        '  opt-bumped: npm:@scope/opt@2.1.0',
        '  repo-only: 9.9.9',
      ].join('\n')

      const canonical = [
        'catalog:',
        '  same: 1.0.0',
        '  bumped: 1.0.0',
        '  downgraded: 1.0.0',
        '  unversioned: 1.0.0',
        '  held-pkg: 2.0.0',
        '  absent-live: 1.0.0',
        '',
        'catalogOptional:',
        '  opt-bumped: npm:@scope/opt@2.0.0',
      ].join('\n')

      const plan = planVowenPinMirror(live, canonical)
      assert.deepEqual(plan.mirrors, [
        {
          blockKey: 'catalog',
          canonicalValue: '1.0.0',
          liveValue: '1.2.0',
          name: 'bumped',
        },
        {
          blockKey: 'catalogOptional',
          canonicalValue: 'npm:@scope/opt@2.0.0',
          liveValue: 'npm:@scope/opt@2.1.0',
          name: 'opt-bumped',
        },
      ])
      assert.deepEqual(plan.skips, [
        {
          blockKey: 'catalog',
          canonicalValue: '1.0.0',
          liveValue: '0.9.0',
          name: 'downgraded',
          reason: 'not-newer',
        },
        {
          blockKey: 'catalog',
          canonicalValue: '1.0.0',
          liveValue: 'catalog:',
          name: 'unversioned',
          reason: 'unversioned',
        },
        {
          blockKey: 'catalog',
          canonicalValue: '2.0.0',
          detail: 'held at 2.0.0 — broken 3.x Release when: 3.1.0 lands',
          liveValue: '3.0.0',
          name: 'held-pkg',
          reason: 'held',
        },
      ])
    })
  })

  describe('rewriteBlockPin', () => {
    it('rewrites matching entry preserving indentation, quoting, and comments, and adds quotes when needed', () => {
      const yaml = [
        'overrides:',
        '  ignored: 1.0.0',
        '',
        'catalog:',
        '  # leading comment',
        '',
        '  other: 1.0.0',
        "  'svgo': 3.3.2 # keep comment",
        '  "quoted": "1.0.0"',
        'catalogOptional:',
        '  opt: 2.0.0',
      ].join('\n')

      const updatedBare = rewriteBlockPin(yaml, 'catalog', 'svgo', '3.3.3')
      assert.match(updatedBare, /  'svgo': 3\.3\.3 # keep comment/)

      const updatedWithColon = rewriteBlockPin(
        updatedBare,
        'catalog',
        'svgo',
        'npm:svgo@3.3.4',
      )
      assert.match(
        updatedWithColon,
        /  'svgo': 'npm:svgo@3\.3\.4' # keep comment/,
      )

      const updatedAlreadyQuoted = rewriteBlockPin(
        updatedWithColon,
        'catalog',
        'quoted',
        '2.0.0',
      )
      assert.match(updatedAlreadyQuoted, /  "quoted": "2\.0\.0"/)
    })

    it('throws What/Where/Saw/Fix when the block or entry is absent', () => {
      const yaml = 'catalog:\n  foo: 1.0.0\nnextBlock:\n  bar: 2.0.0\n'
      assert.throws(
        () => rewriteBlockPin(yaml, 'catalog', 'bar', '3.0.0'),
        /Vowen-pin entry not found for lockstep rewrite[\s\S]*Where: 'bar' under 'catalog:'/,
      )
      assert.throws(
        () => rewriteBlockPin(yaml, 'missing', 'foo', '2.0.0'),
        /Vowen-pin entry not found for lockstep rewrite[\s\S]*Where: 'foo' under 'missing:'/,
      )
    })
  })

  describe('applyVowenPinLockstep', () => {
    it('returns empty when workspace yaml is absent', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pins-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      assert.deepEqual(
        applyVowenPinLockstep(path.join(dir, 'missing.yaml'), [
          path.join(dir, 'canonical.yaml'),
        ]),
        [],
      )
    })

    it('skips missing or clean canonical files, reports skips without writing, and writes through 0444 mirror locks idempotently', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pins-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      const livePath = path.join(dir, 'pnpm-workspace.yaml')
      const cleanPath = path.join(dir, 'clean.yaml')
      const skipOnlyPath = path.join(dir, 'skip-only.yaml')
      const mirrorPath = path.join(dir, 'mirror.yaml')
      const absentPath = path.join(dir, 'absent.yaml')

      writeFileSync(
        livePath,
        [
          'catalog:',
          '  clean: 1.0.0',
          '  bumped: 2.0.0',
          '  older: 0.5.0',
        ].join('\n'),
        'utf8',
      )
      writeFileSync(cleanPath, 'catalog:\n  clean: 1.0.0\n', 'utf8')
      const skipOnlyText = 'catalog:\n  older: 1.0.0\n'
      writeFileSync(skipOnlyPath, skipOnlyText, 'utf8')
      writeFileSync(mirrorPath, 'catalog:\n  bumped: 1.0.0\n', 'utf8')
      chmodSync(mirrorPath, 0o444)

      const results = applyVowenPinLockstep(livePath, [
        absentPath,
        cleanPath,
        skipOnlyPath,
        mirrorPath,
      ])

      assert.deepEqual(results, [
        {
          file: skipOnlyPath,
          mirrored: [],
          skipped: [
            {
              blockKey: 'catalog',
              canonicalValue: '1.0.0',
              liveValue: '0.5.0',
              name: 'older',
              reason: 'not-newer',
            },
          ],
        },
        {
          file: mirrorPath,
          mirrored: [
            {
              blockKey: 'catalog',
              canonicalValue: '1.0.0',
              liveValue: '2.0.0',
              name: 'bumped',
            },
          ],
          skipped: [],
        },
      ])

      assert.equal(readFileSync(skipOnlyPath, 'utf8'), skipOnlyText)
      assert.equal(
        readFileSync(mirrorPath, 'utf8'),
        'catalog:\n  bumped: 2.0.0\n',
      )
      assert.equal(statSync(mirrorPath).mode & 0o777, 0o444)

      // Second run is idempotent for mirrored files.
      const second = applyVowenPinLockstep(livePath, [mirrorPath])
      assert.deepEqual(second, [])
    })
  })

  describe('override pin helpers', () => {
    const manifestSample = [
      '/**',
      ' * Header comment',
      ' */',
      "const UNRELATED = 'ignored'",
      '',
      'export const VOWEN_CANONICAL_OVERRIDES = {',
      '  // comment inside object',
      '  * star comment',
      "  'svgo': '3.3.2',",
      "  vite: '5.4.11',",
      '',
      "  '@scope/pkg': '1.0.0'",
      '}',
      '',
      'export const AFTER = {',
      "  'svgo': '0.0.0',",
      '}',
    ].join('\n')

    it('parseOverridePinLiterals extracts quoted and bare keys and ignores comments/outside lines', () => {
      const parsed = parseOverridePinLiterals(manifestSample)
      assert.deepEqual(
        [...parsed.entries()],
        [
          ['svgo', '3.3.2'],
          ['vite', '5.4.11'],
          ['@scope/pkg', '1.0.0'],
        ],
      )
    })

    it('rewriteOverridePinLiteral updates quoted/bare keys and throws when absent', () => {
      const updatedQuoted = rewriteOverridePinLiteral(
        manifestSample,
        'svgo',
        '3.3.3',
      )
      assert.match(updatedQuoted, /  'svgo': '3\.3\.3',/)

      const updatedBare = rewriteOverridePinLiteral(
        updatedQuoted,
        'vite',
        '5.5.0',
      )
      assert.match(updatedBare, /  vite: '5\.5\.0',/)

      assert.throws(
        () => rewriteOverridePinLiteral(manifestSample, 'missing-key', '1.0.0'),
        /Override-pin literal not found for lockstep rewrite[\s\S]*VOWEN_CANONICAL_OVERRIDES key 'missing-key'/,
      )
    })

    it('planOverridePinMirror mirrors newer pins and skips unversioned/not-newer/held pins', () => {
      holdsMap.set('vite', {
        heldAt: '5.4.11',
        reason: 'vite 6 regression',
        releaseWhen: '6.0.1 out',
      })

      const live = [
        'overrides:',
        '  svgo: 3.3.5',
        '  vite: 6.0.0',
        "  '@scope/pkg': catalog:",
      ].join('\n')

      const plan = planOverridePinMirror(live, manifestSample)
      assert.deepEqual(plan.mirrors, [
        {
          blockKey: 'overrides',
          canonicalValue: '3.3.2',
          liveValue: '3.3.5',
          name: 'svgo',
        },
      ])
      assert.deepEqual(plan.skips, [
        {
          blockKey: 'overrides',
          canonicalValue: '5.4.11',
          detail: 'held at 5.4.11 — vite 6 regression Release when: 6.0.1 out',
          liveValue: '6.0.0',
          name: 'vite',
          reason: 'held',
        },
        {
          blockKey: 'overrides',
          canonicalValue: '1.0.0',
          liveValue: 'catalog:',
          name: '@scope/pkg',
          reason: 'unversioned',
        },
      ])

      const liveUnchangedOrMissing = [
        'overrides:',
        '  svgo: 3.3.2',
        '  vite: 5.0.0',
      ].join('\n')
      const plan2 = planOverridePinMirror(
        liveUnchangedOrMissing,
        manifestSample,
      )
      assert.deepEqual(plan2.mirrors, [])
      assert.deepEqual(plan2.skips, [
        {
          blockKey: 'overrides',
          canonicalValue: '5.4.11',
          liveValue: '5.0.0',
          name: 'vite',
          reason: 'not-newer',
        },
      ])
    })

    it('applyOverridePinLockstep handles missing files, no-op, skip-only, and mirror-locked rewrites', t => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pins-ovr-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))

      const livePath = path.join(dir, 'pnpm-workspace.yaml')
      const manifestPath = path.join(dir, 'catalog-overrides.mts')

      assert.equal(applyOverridePinLockstep(livePath, manifestPath), undefined)

      writeFileSync(livePath, 'overrides:\n  svgo: 3.3.2\n', 'utf8')
      assert.equal(applyOverridePinLockstep(livePath, manifestPath), undefined)

      const manifestText = [
        'export const VOWEN_CANONICAL_OVERRIDES = {',
        "  'svgo': '3.3.2',",
        '} as const',
        '',
      ].join('\n')
      writeFileSync(manifestPath, manifestText, 'utf8')
      assert.equal(applyOverridePinLockstep(livePath, manifestPath), undefined)

      // Skip-only returns result without modifying manifest
      writeFileSync(livePath, 'overrides:\n  svgo: 3.0.0\n', 'utf8')
      const skipResult = applyOverridePinLockstep(livePath, manifestPath)
      assert.deepEqual(skipResult, {
        file: manifestPath,
        mirrored: [],
        skipped: [
          {
            blockKey: 'overrides',
            canonicalValue: '3.3.2',
            liveValue: '3.0.0',
            name: 'svgo',
            reason: 'not-newer',
          },
        ],
      })
      assert.equal(readFileSync(manifestPath, 'utf8'), manifestText)

      // Mirror-locked rewrite
      writeFileSync(livePath, 'overrides:\n  svgo: 3.4.0\n', 'utf8')
      chmodSync(manifestPath, 0o444)
      const mirrorResult = applyOverridePinLockstep(livePath, manifestPath)
      assert.deepEqual(mirrorResult, {
        file: manifestPath,
        mirrored: [
          {
            blockKey: 'overrides',
            canonicalValue: '3.3.2',
            liveValue: '3.4.0',
            name: 'svgo',
          },
        ],
        skipped: [],
      })
      assert.match(readFileSync(manifestPath, 'utf8'), /'svgo': '3\.4\.0',/)
      assert.equal(statSync(manifestPath).mode & 0o777, 0o444)
    })
  })
})
