import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  TagResolution,
  resolveReleaseTag as ResolveReleaseTagDecl,
  runResolve as RunResolveDecl,
} from '../../../../.vowen/scripts/resolve/release-tag.d.mts'
import {
  resolveReleaseTag,
  runResolve,
} from '../../../../.vowen/scripts/resolve/release-tag.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/resolve/release-tag.d.mts',
    import.meta.url,
  ),
)

describe('release-tag.d.mts', () => {
  it('declares TagResolution, resolveReleaseTag, and runResolve matching release-tag.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export type TagResolution =',
      'export declare function resolveReleaseTag(context: {',
      'export declare function runResolve(',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedResolveReleaseTag: typeof ResolveReleaseTagDecl =
      resolveReleaseTag
    const typedRunResolve: typeof RunResolveDecl = runResolve

    const pushResult: TagResolution = typedResolveReleaseTag({
      eventName: 'push',
      inputTag: undefined,
      refName: 'v1.2.3',
    })
    assert.equal(pushResult.ok, true)
    if (pushResult.ok) {
      assert.equal(pushResult.tag, 'v1.2.3')
    }

    const emptyInputResult: TagResolution = typedResolveReleaseTag({
      eventName: 'workflow_dispatch',
      inputTag: '',
      refName: 'main',
    })
    assert.equal(emptyInputResult.ok, false)
    if (!emptyInputResult.ok) {
      assert.equal(emptyInputResult.errorLines.length, 2)
    }

    const appended: Array<{ data: string; filePath: string }> = []
    const errors: string[] = []
    const okCode = typedRunResolve({
      appendImpl: (filePath, data) => {
        appended.push({ data, filePath })
      },
      env: {
        EVENT_NAME: 'push',
        GITHUB_OUTPUT: '/tmp/mock-github-output',
        REF_NAME: 'v3.4.5',
      },
      logError: message => {
        errors.push(message)
      },
    })
    assert.equal(okCode, 0)
    assert.deepEqual(errors, [])
    assert.deepEqual(appended, [
      { data: 'tag=v3.4.5\n', filePath: '/tmp/mock-github-output' },
    ])

    const failCode = typedRunResolve({
      env: {
        EVENT_NAME: 'workflow_dispatch',
        GITHUB_OUTPUT: '/tmp/mock-github-output',
        INPUT_TAG: '',
      },
      logError: message => {
        errors.push(message)
      },
    })
    assert.equal(failCode, 1)
    assert.equal(errors.length, 2)
  })

  it('typed runResolve writes GITHUB_OUTPUT in a temp directory without mutating the repo', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'release-tag-decl-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const outputPath = path.join(dir, 'github-output.txt')
    const typedRunResolve: typeof RunResolveDecl = runResolve
    const errors: string[] = []
    const exitCode = typedRunResolve({
      env: {
        EVENT_NAME: 'workflow_dispatch',
        GITHUB_OUTPUT: outputPath,
        INPUT_TAG: 'v2.0.0',
      },
      logError: message => {
        errors.push(message)
      },
    })
    assert.equal(exitCode, 0)
    assert.deepEqual(errors, [])
    assert.equal(readFileSync(outputPath, 'utf8'), 'tag=v2.0.0\n')
  })
})
