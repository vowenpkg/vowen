import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { hasInteriorComments } from '../../../../../../.config/oxlint-plugin/lib/comment/checks.mts'
import {
  LOCKSTEP_MIRROR_MARKER_RE,
  MAX_DOC_COMMENT_LINES,
  MAX_FILE_HEADER_COMMENT_LINES,
  MAX_LEADING_COMMENT_LINES,
  makeBypassChecker,
  makeBypassCommentChecker,
  makeLineMatcher,
  markerOnlyLineAllows,
  parseLockstepMirrorMarker,
  sourceTextOf,
} from '../../../../../../.config/oxlint-plugin/lib/comment/markers.mts'
import {
  LOCKSTEP_MIRROR_EXEMPT_RULES,
  isLockstepMirror,
  isLockstepMirrorExemptRule,
} from '../../../../../../.config/oxlint-plugin/lib/lockstep-mirror.mts'

import type {
  AstComment,
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'

function makeContext(text: string): RuleContext {
  return {
    id: 'test-rule',
    report: () => {},
    sourceCode: {
      ast: { body: [], range: [0, text.length], type: 'Program' },
      getText: () => text,
      visitorKeys: {},
    },
  }
}

describe('comment-checks', () => {
  it('detects comments strictly inside first and last child spans', () => {
    const container: AstNode = { range: [0, 50], type: 'ObjectExpression' }
    const first: AstNode = { range: [10, 15], type: 'Property' }
    const last: AstNode = { range: [30, 35], type: 'Property' }

    assert.equal(hasInteriorComments({}, container, first, last), false)

    const beforeComment: AstComment = {
      range: [2, 8],
      type: 'Line',
      value: 'before',
    }
    const insideComment: AstComment = {
      range: [18, 25],
      type: 'Line',
      value: 'inside',
    }
    const afterComment: AstComment = {
      range: [40, 48],
      type: 'Line',
      value: 'after',
    }

    assert.equal(
      hasInteriorComments(
        { getCommentsInside: () => [beforeComment, afterComment] },
        container,
        first,
        last,
      ),
      false,
    )
    assert.equal(
      hasInteriorComments(
        { getCommentsInside: () => [beforeComment, insideComment] },
        container,
        first,
        last,
      ),
      true,
    )
  })
})

describe('comment-markers', () => {
  it('reads source text across context shapes', () => {
    assert.equal(sourceTextOf(makeContext('hello')), 'hello')
    assert.equal(
      sourceTextOf({
        getSourceCode: () => ({
          ast: { body: [], range: [0, 3], type: 'Program' },
          getText: () => 'abc',
          visitorKeys: {},
        }),
        id: 'r',
        report: () => {},
        sourceCode: {
          ast: { body: [], range: [0, 0], type: 'Program' },
          getText: () => '',
          visitorKeys: {},
        },
      }),
      'abc',
    )
    assert.equal(
      sourceTextOf({
        id: 'r',
        report: () => {},
        sourceCode: {
          ast: { body: [], range: [0, 3], type: 'Program' },
          text: 'xyz',
          visitorKeys: {},
        } as unknown as RuleContext['sourceCode'],
      }),
      'xyz',
    )
    assert.equal(
      sourceTextOf({
        id: 'r',
        report: () => {},
        sourceCode: {} as unknown as RuleContext['sourceCode'],
      }),
      '',
    )
  })

  it('matches bypass comments via loc, range fallback, and comment blocks', () => {
    assert.equal(MAX_LEADING_COMMENT_LINES, 12)
    assert.equal(MAX_FILE_HEADER_COMMENT_LINES, 20)
    assert.equal(MAX_DOC_COMMENT_LINES, 40)

    assert.equal(
      markerOnlyLineAllows(
        '// oxlint-disable-next-line vowen/test-rule',
        'test-rule',
      ),
      true,
    )
    assert.equal(
      markerOnlyLineAllows(
        'const x = 1 // oxlint-disable-line vowen/test-rule',
        'test-rule',
      ),
      false,
    )

    const source = [
      'const a = 0',
      '// oxlint-disable-next-line vowen/prefer-ellipsis-char',
      '// continuation comment',
      '',
      'const b = 1',
      'const c = 2 // oxlint-disable-next-line vowen/prefer-ellipsis-char',
      'const c2 = 2',
      'const d = 3',
    ].join('\n')

    const checker = makeBypassCommentChecker(
      makeContext(source),
      'literal-ellipsis',
    )
    // Line 5 (b) is preceded by contiguous comment block + blank line.
    assert.equal(checker({ loc: { start: { line: 5 } } }), true)
    // Line 6 (c) matches via trailing comment on own line.
    assert.equal(checker({ loc: { start: { line: 6 } } }), true)
    // Line 8 (d) stops at line 7 (non-comment code) and does not match.
    assert.equal(checker({ loc: { start: { line: 8 } } }), false)
    // Range-only fallback counting newlines up to offset of line 5.
    const line5Offset = source.indexOf('const b')
    assert.equal(checker({ range: [line5Offset, line5Offset + 5] }), true)
    // Missing loc & range -> -1 -> false.
    assert.equal(checker({}), false)
    // Line < 1 -> false.
    assert.equal(checker({ loc: { start: { line: 0 } } }), false)
    // Line past end of source -> falls back to '' without throwing.
    assert.equal(checker({ loc: { start: { line: 99 } } }), false)

    const customMatcher = makeLineMatcher(
      makeContext('allow-here\nconst y = 0\nconst x = 1'),
      {
        test: (line: string) => line.includes('allow-here'),
      },
    )
    assert.equal(customMatcher({ loc: { start: { line: 3 } } }), false)

    const directBypass = makeBypassChecker(
      makeContext('// oxlint-disable-next-line vowen/my-rule\nconst x = 1'),
      'vowen/my-rule',
    )
    assert.equal(directBypass({ loc: { start: { line: 2 } } }), true)
  })

  it('parses lockstep mirror markers only in the leading comment header', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567'
    assert.equal(
      LOCKSTEP_MIRROR_MARKER_RE.test(`// @lockstep-mirror foo.ts @ ${sha}`),
      true,
    )
    assert.deepEqual(
      parseLockstepMirrorMarker(
        `#!/usr/bin/env node\n\n// header\n// @lockstep-mirror pkg/foo.ts @ ${sha}\nconst x = 1\n`,
      ),
      { sha, upstreamPath: 'pkg/foo.ts' },
    )
    assert.equal(
      parseLockstepMirrorMarker(
        `const x = 1\n// @lockstep-mirror pkg/foo.ts @ ${sha}\n`,
      ),
      undefined,
    )
    assert.equal(parseLockstepMirrorMarker('// just a comment\n'), undefined)
  })
})

describe('lockstep-mirror', () => {
  it('identifies lockstep mirror files and exempt rules', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567'
    assert.equal(
      isLockstepMirror(
        makeContext(`// @lockstep-mirror src/foo.ts @ ${sha}\nconst x = 1\n`),
      ),
      true,
    )
    assert.equal(isLockstepMirror(makeContext('const x = 1\n')), false)

    assert.equal(LOCKSTEP_MIRROR_EXEMPT_RULES.includes('curly'), true)
    assert.equal(isLockstepMirrorExemptRule('curly'), true)
    assert.equal(
      isLockstepMirrorExemptRule('  vowen/no-default-export  '),
      true,
    )
    assert.equal(isLockstepMirrorExemptRule('vowen/other-rule'), false)
  })
})
