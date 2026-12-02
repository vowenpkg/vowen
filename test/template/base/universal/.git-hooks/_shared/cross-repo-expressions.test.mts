import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AcornNode } from '../../../../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
import { tryParse } from '../../../../../../packages/ai/catalog/hooks/vowen/_shared/ast/core.mts'
import {
  evaluateRepositoryExpression,
  isRepositoryPathExpression,
  repositoryAstNode,
  repositoryExpressionName,
} from '../../../../../../template/base/universal/.git-hooks/_shared/cross-repo-expressions.mts'
import type { RepositoryExpressionContext } from '../../../../../../template/base/universal/.git-hooks/_shared/cross-repo-expressions.mts'

function parseExpr(code: string): AcornNode {
  const program = tryParse(code)
  assert.ok(program, `expected program for: ${code}`)
  const body = program['body'] as AcornNode[]
  const stmt = body[0]!
  return (stmt['expression'] as AcornNode | undefined) ?? stmt
}

function makeContext(
  entries: Array<[string, string | undefined]> = [],
): RepositoryExpressionContext {
  const bindings = new Map<string, AcornNode | undefined>()
  for (const [key, expr] of entries) {
    bindings.set(key, expr === undefined ? undefined : parseExpr(expr))
  }
  return {
    root: '/repo',
    file: '/repo/src/mod.mts',
    bindings,
  }
}

test('repositoryAstNode filters non-AST values', () => {
  assert.equal(repositoryAstNode(null), undefined)
  assert.equal(repositoryAstNode(undefined), undefined)
  assert.equal(repositoryAstNode('Identifier'), undefined)
  assert.equal(repositoryAstNode({ type: 42 }), undefined)
  const node: AcornNode = { type: 'Identifier', start: 0, end: 1, name: 'x' }
  assert.equal(repositoryAstNode(node), node)
})

test('repositoryExpressionName resolves identifiers, meta properties, and member chains', () => {
  assert.equal(repositoryExpressionName(undefined), '')
  assert.equal(repositoryExpressionName(parseExpr('foo')), 'foo')
  assert.equal(
    repositoryExpressionName(parseExpr('import.meta.url')),
    'import.meta.url',
  )
  assert.equal(
    repositoryExpressionName(parseExpr('path.posix.join')),
    'path.posix.join',
  )
  assert.equal(repositoryExpressionName(parseExpr('obj[key]')), '')
  assert.equal(repositoryExpressionName(parseExpr('"lit"')), '')
})

test('isRepositoryPathExpression matches path helpers and URL constructor', () => {
  for (const expr of [
    'join("a", "b")',
    'path.join("a", "b")',
    'path.posix.resolve("a")',
    'posix.dirname("a/b")',
    'win32.join("a", "b")',
    'path.win32.resolve("a")',
    'fileURLToPath("file:///a")',
    'new URL("./a", import.meta.url)',
  ]) {
    assert.equal(isRepositoryPathExpression(parseExpr(expr)), true, expr)
  }

  for (const expr of ['customJoin("a", "b")', 'new Date()', 'identifierOnly']) {
    assert.equal(isRepositoryPathExpression(parseExpr(expr)), false, expr)
  }
})

test('evaluateRepositoryExpression handles literals, templates, binary +, names, and cycles', () => {
  const ctx = makeContext([
    ['dir', 'REPO_ROOT'],
    ['loopA', 'loopB'],
    ['loopB', 'loopA'],
    ['unknownRef', undefined],
  ])

  assert.equal(evaluateRepositoryExpression(undefined, ctx), undefined)
  assert.equal(evaluateRepositoryExpression(parseExpr('"abc"'), ctx), 'abc')
  assert.equal(evaluateRepositoryExpression(parseExpr('123'), ctx), undefined)

  assert.equal(
    evaluateRepositoryExpression(parseExpr('`${dir}/sub`'), ctx),
    '/repo/sub',
  )
  assert.equal(evaluateRepositoryExpression(parseExpr('`plain`'), ctx), 'plain')
  assert.equal(
    evaluateRepositoryExpression(parseExpr('`${missing}/sub`'), ctx),
    undefined,
  )

  assert.equal(
    evaluateRepositoryExpression(parseExpr('dir + "/file.mts"'), ctx),
    '/repo/file.mts',
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('missing + "/file"'), ctx),
    undefined,
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('"/file" + missing'), ctx),
    undefined,
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('"a" === "b"'), ctx),
    undefined,
  )

  assert.equal(
    evaluateRepositoryExpression(parseExpr('__dirname'), ctx),
    '/repo/src',
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('import.meta.dirname'), ctx),
    '/repo/src',
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('__filename'), ctx),
    '/repo/src/mod.mts',
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('import.meta.url'), ctx),
    '/repo/src/mod.mts',
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('REPO_ROOT'), ctx),
    '/repo',
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('notBound'), ctx),
    undefined,
  )
  assert.equal(evaluateRepositoryExpression(parseExpr('loopA'), ctx), undefined)
  assert.equal(
    evaluateRepositoryExpression(parseExpr('unknownRef'), ctx),
    undefined,
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('foo.bar'), ctx),
    undefined,
  )
})

test('evaluateRepositoryExpression evaluates process.cwd, URL, fileURLToPath, dirname, join, resolve', () => {
  const ctx = makeContext()

  assert.equal(
    evaluateRepositoryExpression(parseExpr('process.cwd()'), ctx),
    '/repo',
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('otherFn("a")'), ctx),
    undefined,
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('path.join(missing, "a")'), ctx),
    undefined,
  )

  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('new URL("file:///tmp/x.mts")'),
      ctx,
    ),
    '/tmp/x.mts',
  )
  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('new URL("file://invalid-host/tmp/x")'),
      ctx,
    ),
    undefined,
  )
  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('new URL("./other.mts", import.meta.url)'),
      ctx,
    ),
    '/repo/src/other.mts',
  )
  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('new URL("./other.mts", "https://example.com/a.mts")'),
      ctx,
    ),
    undefined,
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('new URL("./other.mts")'), ctx),
    undefined,
  )

  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('fileURLToPath("file:///tmp/y.mts")'),
      ctx,
    ),
    '/tmp/y.mts',
  )
  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('fileURLToPath(import.meta.url)'),
      ctx,
    ),
    '/repo/src/mod.mts',
  )

  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('path.dirname(import.meta.url)'),
      ctx,
    ),
    '/repo/src',
  )
  assert.equal(
    evaluateRepositoryExpression(parseExpr('path.dirname()'), ctx),
    undefined,
  )

  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('path.join(REPO_ROOT, "src", "a.mts")'),
      ctx,
    ),
    '/repo/src/a.mts',
  )
  assert.equal(
    evaluateRepositoryExpression(
      parseExpr('path.resolve("sub", "b.mts")'),
      ctx,
    ),
    '/repo/sub/b.mts',
  )
})
