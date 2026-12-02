import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkJavaGradle,
  checkJavaGradleText,
  runCheckJavaGradleCli,
} from '../../../../packages/check/code-is-law/check-java-gradle.mts'

test('checkJavaGradleText catches plaintext repos, allowInsecureProtocol, and hardcoded passwords', () => {
  const clean = [
    '// gradle',
    'repositories {',
    '  maven { url = uri("https://repo.maven.apache.org/maven2") }',
    '}',
  ].join('\n')
  assert.deepEqual(checkJavaGradleText('build.gradle.kts', clean), [])

  const bad = [
    'maven { url = "http://repo.internal.example/m2" }',
    'isAllowInsecureProtocol = true',
    'password = "hardcoded-password"',
  ].join('\n')
  assert.deepEqual(
    checkJavaGradleText('build.gradle.kts', bad).map(v => v.rule),
    ['jvm-plaintext-repo', 'jvm-insecure-protocol', 'jvm-hardcoded-password'],
  )
})

test('checkJavaGradle runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jvm-'))
  try {
    assert.equal(runCheckJavaGradleCli([], root), 0)

    writeFileSync(
      path.join(root, 'pom.xml'),
      '<project><repositories><repository><url>https://repo.maven.apache.org/maven2</url></repository></repositories></project>\n',
    )
    assert.equal(checkJavaGradle(root).checkedFiles, 1)
    assert.equal(runCheckJavaGradleCli([], root), 0)
    assert.equal(runCheckJavaGradleCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'pom.xml'),
      '<project><password>plaintext123</password></project>\n',
    )
    assert.equal(runCheckJavaGradleCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-java-gradle.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkJavaGradle().ok, true)
})
