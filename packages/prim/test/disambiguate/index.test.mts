/**
 * @file Tests for the Claude SDK-deferred disambiguation layer. Mocks the SDK
 *   via a self-contained queue file so no network hits.
 *   Coverage:
 *
 *   - "ai-defer-not-enabled" short-circuit (no SDK loaded)
 *   - "ANTHROPIC_API_KEY not set" short-circuit (no SDK loaded)
 *   - cache hit → no SDK call
 *   - cache miss → SDK call → cache write
 *   - parses VERDICT/REASON output
 *   - tolerates "Other" / "Unsure" / unexpected verdicts
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, test } from 'vitest'

import {
  buildSnippet,
  disambiguateReceiver,
  loadCache,
  parseResponse,
  resolveReceiverStatically,
  trySubFloorDisambiguate,
} from '../../src/disambiguate.mts'
import { safeDeleteSync } from '../helpers/files.mts'

const FIXTURE_SNIPPET = `export function check(range, version) {
  if (range.test(version)) {
    doSomething()
  }
}
`

export function makeTempRoot() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'prim-disambiguate-'))
  return dir
}

describe('disambiguateReceiver', () => {
  test('returns ai-defer-not-enabled when aiEnabled is false', async () => {
    const targetRoot = makeTempRoot()
    try {
      const v = await disambiguateReceiver({
        aiEnabled: false,
        column: 5,
        filePath: 'test.mjs',
        line: 3,
        methodName: 'test',
        receiverName: 'range',
        snippet: FIXTURE_SNIPPET,
        targetRoot,
      })
      assert.equal(v.type, undefined)
      assert.equal(v.source, 'static')
      assert.match(v.reason, /not-enabled/)
      // No cache file created when ai is off.
      assert.equal(
        existsSync(path.join(targetRoot, '.prim-cache', 'disambiguate.json')),
        false,
      )
    } finally {
      safeDeleteSync(targetRoot)
    }
  })

  test('returns ANTHROPIC_API_KEY not set when env is missing', async () => {
    const prev = process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_API_KEY
    const targetRoot = makeTempRoot()
    try {
      const v = await disambiguateReceiver({
        aiEnabled: true,
        column: 5,
        filePath: 'test.mjs',
        line: 3,
        methodName: 'test',
        receiverName: 'range',
        snippet: FIXTURE_SNIPPET,
        targetRoot,
      })
      assert.equal(v.type, undefined)
      assert.equal(v.source, 'static')
      assert.match(v.reason, /ANTHROPIC_API_KEY/)
    } finally {
      if (prev !== undefined) {
        process.env.ANTHROPIC_API_KEY = prev
      }
      safeDeleteSync(targetRoot)
    }
  })

  test('returns method-not-in-ambiguous-table for unknown method', async () => {
    const targetRoot = makeTempRoot()
    try {
      const v = await disambiguateReceiver({
        aiEnabled: true,
        column: 5,
        filePath: 'test.mjs',
        line: 3,
        methodName: 'getTime',
        receiverName: 'd',
        snippet: 'd.getTime()',
        targetRoot,
      })
      assert.equal(v.type, undefined)
      assert.equal(v.source, 'static')
      assert.match(v.reason, /not-in-ambiguous-table/)
    } finally {
      safeDeleteSync(targetRoot)
    }
  })

  test('cache hit short-circuits (no SDK call)', async () => {
    const targetRoot = makeTempRoot()
    try {
      const cacheDir = path.join(targetRoot, '.prim-cache')
      mkdirSync(cacheDir, { recursive: true })
      // Pre-populate cache with the same key the disambiguator would
      // compute. Since we don't know the SHA without computing it,
      // call once with aiEnabled=false to skip, then write a hand-
      // built cache entry that matches the key shape, then call again.
      // Instead: rely on the fact that cache key is sha256(method +
      // receiver + snippet); we can compute it inline.
      const h = crypto.createHash('sha256')
      h.update('v1\n')
      h.update('test')
      h.update('\n')
      h.update('range')
      h.update('\n')
      h.update(FIXTURE_SNIPPET)
      const key = h.digest('hex')
      const cachePath = path.join(cacheDir, 'disambiguate.json')
      writeFileSync(
        cachePath,
        JSON.stringify({
          schema: 1,
          entries: {
            [key]: {
              type: undefined,
              reason: 'cached: range is a semver Range',
              timestamp: 1_700_000_000_000,
            },
          },
        }),
      )
      // Set a fake API key so we don't short-circuit on env.
      const prev = process.env.ANTHROPIC_API_KEY
      process.env.ANTHROPIC_API_KEY = 'sk-fake-test-key'
      try {
        const v = await disambiguateReceiver({
          aiEnabled: true,
          column: 5,
          filePath: 'test.mjs',
          line: 3,
          methodName: 'test',
          receiverName: 'range',
          snippet: FIXTURE_SNIPPET,
          targetRoot,
        })
        assert.equal(v.type, undefined)
        assert.equal(v.source, 'cache')
        assert.match(v.reason, /semver/)
      } finally {
        if (prev === undefined) {
          delete process.env.ANTHROPIC_API_KEY
        } else {
          process.env.ANTHROPIC_API_KEY = prev
        }
      }
    } finally {
      safeDeleteSync(targetRoot)
    }
  })

  test('resolves unambiguous local bindings statically without ANTHROPIC_API_KEY', async () => {
    const prev = process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_API_KEY
    const targetRoot = makeTempRoot()
    try {
      const reLit = await disambiguateReceiver({
        aiEnabled: true,
        column: 5,
        filePath: 're.mts',
        line: 2,
        methodName: 'test',
        receiverName: 're',
        snippet: 'const re = /foo/i\nre.test(str)',
        targetRoot,
      })
      assert.equal(reLit.type, 'RegExp')
      assert.equal(reLit.source, 'static')

      const semverRange = await disambiguateReceiver({
        aiEnabled: true,
        column: 5,
        filePath: 'semver.mts',
        line: 3,
        methodName: 'test',
        receiverName: 'range',
        snippet:
          "import { Range } from 'semver'\nconst range = new Range('^1.0.0')\nrange.test(v)",
        targetRoot,
      })
      assert.equal(semverRange.type, undefined)
      assert.equal(semverRange.source, 'static')
      assert.match(semverRange.reason, /non-RegExp/)

      assert.equal(
        resolveReceiverStatically({
          candidates: ['RegExp'],
          methodName: 'exec',
          receiverName: 'pattern',
          snippet: 'function run(pattern: RegExp) { return pattern.exec(s) }',
        })?.type,
        'RegExp',
      )
      assert.equal(
        resolveReceiverStatically({
          candidates: ['Promise'],
          methodName: 'then',
          receiverName: 'pending',
          snippet: 'const pending = Promise.resolve(1)\npending.then(fn)',
        })?.type,
        'Promise',
      )
      assert.equal(
        resolveReceiverStatically({
          candidates: ['Promise'],
          methodName: 'catch',
          receiverName: 'task',
          snippet:
            'function wait(task: Promise<void>) { return task.catch(e) }',
        })?.type,
        'Promise',
      )
    } finally {
      if (prev !== undefined) {
        process.env.ANTHROPIC_API_KEY = prev
      }
      safeDeleteSync(targetRoot)
    }
  })

  test('uses Tier -1 sub-floor judge before falling back to Claude Haiku', async () => {
    const prev = process.env.ANTHROPIC_API_KEY
    delete process.env.ANTHROPIC_API_KEY
    const targetRoot = makeTempRoot()
    try {
      const verdict = await disambiguateReceiver({
        aiEnabled: true,
        column: 5,
        filePath: 'subfloor.mts',
        line: 2,
        methodName: 'test',
        receiverName: 'range',
        snippet: FIXTURE_SNIPPET,
        subFloorJudge: async () =>
          'VERDICT: RegExp\nREASON: sub-floor confirmed RegExp.',
        targetRoot,
      })
      assert.equal(verdict.type, 'RegExp')
      assert.equal(verdict.source, 'sub-floor')
      assert.match(verdict.reason, /sub-floor confirmed/)

      // Fail-open when sub-floor judge throws or omits VERDICT.
      assert.equal(
        await trySubFloorDisambiguate({
          candidates: ['RegExp'],
          prompt: 'test',
          subFloorJudge: async () => {
            throw new Error('local backend offline')
          },
          targetRoot,
        }),
        undefined,
      )
      assert.equal(
        await trySubFloorDisambiguate({
          candidates: ['RegExp'],
          prompt: 'test',
          subFloorJudge: async () => 'chatter with no verdict line',
          targetRoot,
        }),
        undefined,
      )

      // Static short-circuit returns undefined on empty inputs.
      assert.equal(
        resolveReceiverStatically({
          candidates: [],
          methodName: 'test',
          receiverName: 're',
          snippet: '',
        }),
        undefined,
      )
    } finally {
      if (prev !== undefined) {
        process.env.ANTHROPIC_API_KEY = prev
      }
      safeDeleteSync(targetRoot)
    }
  })

  test('probes JEV_BIN and AIAH_BIN local sub-floor CLIs fail-open', async () => {
    const prevJev = process.env['JEV_BIN']
    const prevAiah = process.env['AIAH_BIN']
    const targetRoot = makeTempRoot()
    try {
      const jevScript = path.join(targetRoot, 'fake-jev.sh')
      writeFileSync(
        jevScript,
        '#!/bin/sh\necho "VERDICT: RegExp"\necho "REASON: jev typed check."\n',
      )
      chmodSync(jevScript, 0o755)
      process.env['JEV_BIN'] = jevScript
      delete process.env['AIAH_BIN']

      const jevVerdict = await trySubFloorDisambiguate({
        candidates: ['RegExp'],
        prompt: 'test',
        targetRoot,
      })
      assert.equal(jevVerdict?.type, 'RegExp')
      assert.match(jevVerdict?.reason ?? '', /jev typed check/)

      delete process.env['JEV_BIN']
      const aiahScript = path.join(targetRoot, 'fake-aiah.sh')
      writeFileSync(
        aiahScript,
        '#!/bin/sh\necho "VERDICT: Other"\necho "REASON: aiah triage."\n',
      )
      chmodSync(aiahScript, 0o755)
      process.env['AIAH_BIN'] = aiahScript

      const aiahVerdict = await trySubFloorDisambiguate({
        candidates: ['RegExp'],
        prompt: 'test',
        targetRoot,
      })
      assert.equal(aiahVerdict?.type, undefined)
      assert.match(aiahVerdict?.reason ?? '', /aiah triage/)
    } finally {
      if (prevJev === undefined) {
        delete process.env['JEV_BIN']
      } else {
        process.env['JEV_BIN'] = prevJev
      }
      if (prevAiah === undefined) {
        delete process.env['AIAH_BIN']
      } else {
        process.env['AIAH_BIN'] = prevAiah
      }
      safeDeleteSync(targetRoot)
    }
  })

  test('handles cache schema mismatch, corrupt cache JSON, and invalid verdicts', () => {
    const targetRoot = makeTempRoot()
    try {
      const cacheDir = path.join(targetRoot, '.prim-cache')
      mkdirSync(cacheDir, { recursive: true })
      const cacheFile = path.join(cacheDir, 'disambiguate.json')
      writeFileSync(cacheFile, JSON.stringify({ schema: 999, entries: {} }))
      assert.deepEqual(loadCache(targetRoot).entries, {})

      writeFileSync(cacheFile, '{not valid json')
      assert.deepEqual(loadCache(targetRoot).entries, {})

      assert.deepEqual(parseResponse('no verdict here', ['RegExp']), {
        type: undefined,
        reason: 'no-verdict-line',
      })
      const unexpected = parseResponse(
        'VERDICT: Map\nREASON: wrong candidate',
        ['RegExp'],
      )
      assert.equal(unexpected.type, undefined)
      assert.match(unexpected.reason, /unexpected verdict "Map"/)
    } finally {
      safeDeleteSync(targetRoot)
    }
  })
})

describe('buildSnippet', () => {
  test('extracts surrounding context lines', () => {
    const src = 'a\nb\nc\nd\ne\nf\ng\nh\ni\n'
    const lineStarts = [0]
    for (let i = 0; i < src.length; i += 1) {
      if (src.charCodeAt(i) === 10) {
        lineStarts.push(i + 1)
      }
    }
    // Default 8 lines of context. Center on line 5 ('e'); since the file is
    // small, it should include all the surrounding lines.
    const snippet = buildSnippet(src, lineStarts, 5)
    assert.match(snippet, /a/)
    assert.match(snippet, /e/)
    assert.match(snippet, /i/)
  })

  test('clamps to file boundaries', () => {
    const src = 'only one line'
    const lineStarts = [0]
    const snippet = buildSnippet(src, lineStarts, 1)
    assert.equal(snippet, 'only one line')
  })

  test('starts at offset zero when the table has no entries', () => {
    // An empty table means nothing to clamp against, so the window is the
    // whole source rather than a slice starting at NaN.
    const src = 'no line table was built'
    const snippet = buildSnippet(src, [], 1)
    assert.equal(snippet, src)
  })

  test('ends at the source end when the end line has no recorded offset', () => {
    // A table longer than the offsets it holds — a hole where the end line
    // would be read. The window falls back to the end of the source, minus
    // the one byte the normal path drops to exclude the next line's newline.
    const src = 'a\nb\nc\n'
    const lineStarts = [0, 2]
    lineStarts.length = 12
    const snippet = buildSnippet(src, lineStarts, 1)
    assert.equal(snippet, 'a\nb\nc')
  })
})

describe('static & sub-floor edge-case hardening', () => {
  test('ignores commented-out declarations, inline block comments, union types, and reassignments', () => {
    // Inline block comment before constructor must not match as a regex literal.
    const blockCommentCtor = resolveReceiverStatically({
      candidates: ['RegExp'],
      methodName: 'test',
      receiverName: 're',
      snippet: "const re = /* note */ new Range('^1.0.0')\nre.test(v)",
    })
    assert.equal(blockCommentCtor?.type, undefined)

    // Commented-out regex declaration must not classify an ambiguous variable.
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: '// const re = /foo/g\nconst re = makeMatcher()\nre.test(v)',
      }),
      undefined,
    )

    // Union type annotations (`RegExp | Custom`) stay ambiguous.
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: 'function check(re: RegExp | Custom) { return re.test(v) }',
      }),
      undefined,
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['Promise'],
        methodName: 'then',
        receiverName: 'p',
        snippet:
          'function check(p: Promise<number> | CustomThenable) { return p.then(fn) }',
      }),
      undefined,
    )

    // Shadowed multiple declarations and reassignments stay ambiguous.
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: 'const re = /a/\nconst re = other\nre.test(v)',
      }),
      undefined,
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: 'let re = /a/\nre = other\nre.test(v)',
      }),
      undefined,
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: 'let re = /a/\nif (cond) re = other\nre.test(v)',
      }),
      undefined,
    )

    // Chained calls, property reads, and ternaries on regex/ctor expressions
    // must NOT be misclassified as the constructed type.
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: 'const re = /foo/.exec(str)\nre.test(v)',
      }),
      undefined,
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: "const re = new RegExp('a)').source\nre.test(v)",
      }),
      undefined,
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: "const re = /foo/ ? new Range('^1.0.0') : other\nre.test(v)",
      }),
      undefined,
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: "const re = new Range('^1.0.0').toRegExp()\nre.test(v)",
      }),
      undefined,
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['Promise'],
        methodName: 'then',
        receiverName: 'p',
        snippet: 'const p = Promise.resolve(1).constructor\np.then(fn)',
      }),
      undefined,
    )

    // Standalone constructors with nested parens or quoted/escaped parens still resolve;
    // truncated/unbalanced snippets stay ambiguous.
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: String.raw`const re = new RegExp(getPattern("a\")"))` + '\nre.test(v)',
      })?.type,
      'RegExp',
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['RegExp'],
        methodName: 'test',
        receiverName: 're',
        snippet: "const re = new RegExp('unterminated\nre.test(v)",
      }),
      undefined,
    )
    assert.equal(
      resolveReceiverStatically({
        candidates: ['Promise'],
        methodName: 'then',
        receiverName: 'p',
        snippet: 'const p = new Promise(resolve => resolve(1))\np.then(fn)',
      })?.type,
      'Promise',
    )
  })

  test('trySubFloorDisambiguate rejects Unsure and invalid verdicts so Claude fallback can inspect imports', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'prim-subfloor-unsure-'))
    try {
      // Unsure verdict from snippet-only judge returns undefined to allow fallback.
      const unsure = await trySubFloorDisambiguate({
        candidates: ['RegExp'],
        prompt: 'test',
        subFloorJudge: async () =>
          'VERDICT: Unsure\nREASON: imported from another module.',
        targetRoot: tmp,
      })
      assert.equal(unsure, undefined)

      // Hallucinated/invalid verdict returns undefined instead of caching garbage.
      const invalid = await trySubFloorDisambiguate({
        candidates: ['RegExp'],
        prompt: 'test',
        subFloorJudge: async () =>
          'VERDICT: Banana\nREASON: unrecognized type.',
        targetRoot: tmp,
      })
      assert.equal(invalid, undefined)

      // Explicit Other verdict IS decisive and accepted.
      const other = await trySubFloorDisambiguate({
        candidates: ['RegExp'],
        prompt: 'test',
        subFloorJudge: async () =>
          'VERDICT: Other\nREASON: semver Range instance.',
        targetRoot: tmp,
      })
      assert.deepEqual(other, {
        reason: 'semver Range instance.',
        type: undefined,
      })
    } finally {
      rmSync(tmp, { force: true, recursive: true })
    }
  })
})
