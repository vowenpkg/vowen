import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkMavenPom,
  checkMavenPomText,
  runCheckMavenPomCli,
} from '../../../../packages/check/code-is-law/check-maven-pom.mts'

test('checkMavenPomText catches plaintext http:// repos, LATEST/RELEASE versions, checksum ignore, and allowInsecureProtocol', () => {
  const clean = [
    '<!-- pom -->',
    '<project>',
    '  <url>https://repo.maven.apache.org/maven2</url>',
    '  <version>1.2.3</version>',
    '</project>',
  ].join('\n')
  assert.deepEqual(checkMavenPomText('pom.xml', clean), [])

  const bad = [
    '<project>',
    '  <url>http://insecure.example.com/maven</url>',
    '  <version>LATEST</version>',
    '  <checksumPolicy>ignore</checksumPolicy>',
    '  <allowInsecureProtocol>true</allowInsecureProtocol>',
    '</project>',
  ].join('\n')
  assert.deepEqual(
    checkMavenPomText('pom.xml', bad).map(v => v.rule),
    [
      'maven-plaintext-repo-url',
      'maven-floating-version',
      'maven-checksum-policy-ignore',
      'maven-insecure-protocol',
    ],
  )
})

test('checkMavenPom scans pom.xml files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-maven-'))
  try {
    assert.equal(checkMavenPom(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'svc'), { recursive: true })
    writeFileSync(
      path.join(root, 'svc/pom.xml'),
      '<project><version>1.0.0</version></project>\n',
    )
    assert.equal(runCheckMavenPomCli([], root), 0)
    assert.equal(runCheckMavenPomCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'pom.xml'),
      '<project><version>RELEASE</version></project>\n',
    )
    assert.equal(runCheckMavenPomCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkMavenPom().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-maven-pom.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
