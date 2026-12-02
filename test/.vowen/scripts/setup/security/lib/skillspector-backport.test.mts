import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  applySkillSpectorTextViewBackport,
  findSkillSpectorSitePackages,
  isTextViewBackportApplied,
} from '../../../../../../.vowen/scripts/setup/security/lib/skillspector-backport.mts'

function makeTempVenv(t: test.TestContext): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-backport-test-'))
  t.after(() => {
    rmSync(root, { force: true, recursive: true })
  })
  return root
}

test('findSkillSpectorSitePackages locates Windows and POSIX site-packages', t => {
  const winVenv = makeTempVenv(t)
  const winSite = path.join(winVenv, 'Lib', 'site-packages', 'skillspector')
  mkdirSync(winSite, { recursive: true })
  writeFileSync(path.join(winSite, 'artifacts.py'), '')
  assert.equal(
    findSkillSpectorSitePackages(winVenv),
    path.join(winVenv, 'Lib', 'site-packages'),
  )

  const posixVenv = makeTempVenv(t)
  const posixSite = path.join(
    posixVenv,
    'lib',
    'python3.12',
    'site-packages',
    'skillspector',
  )
  mkdirSync(posixSite, { recursive: true })
  writeFileSync(path.join(posixSite, 'artifacts.py'), '')
  assert.equal(
    findSkillSpectorSitePackages(posixVenv),
    path.join(posixVenv, 'lib', 'python3.12', 'site-packages'),
  )

  const emptyVenv = makeTempVenv(t)
  assert.equal(findSkillSpectorSitePackages(emptyVenv), undefined)

  // POSIX lib/ containing a file, a non-python directory, and a python dir
  // without skillspector/artifacts.py returns undefined.
  const noArtifactsVenv = makeTempVenv(t)
  mkdirSync(path.join(noArtifactsVenv, 'lib', 'pkgconfig'), { recursive: true })
  mkdirSync(path.join(noArtifactsVenv, 'lib', 'python3.12', 'site-packages'), {
    recursive: true,
  })
  writeFileSync(path.join(noArtifactsVenv, 'lib', 'README.txt'), 'skip')
  assert.equal(findSkillSpectorSitePackages(noArtifactsVenv), undefined)
})

test('applySkillSpectorTextViewBackport handles missing-patch, missing-site-packages, already-applied, applied, and failed', async t => {
  const root = makeTempVenv(t)
  const missingPatch = await applySkillSpectorTextViewBackport({
    patchPath: path.join(root, 'nope.patch'),
    venvDir: root,
  })
  assert.equal(missingPatch.state, 'missing-patch')

  const patchPath = path.join(root, 'reuse.patch')
  writeFileSync(patchPath, 'diff --git a/x b/x\n')
  const missingSite = await applySkillSpectorTextViewBackport({
    patchPath,
    venvDir: root,
  })
  assert.equal(missingSite.state, 'missing-site-packages')

  const site = path.join(root, 'lib', 'python3.12', 'site-packages')
  const pkg = path.join(site, 'skillspector')
  mkdirSync(pkg, { recursive: true })
  writeFileSync(
    path.join(pkg, 'artifacts.py'),
    'def security_text_views(): pass\n',
  )
  assert.equal(isTextViewBackportApplied(site), false)

  const checkFail = await applySkillSpectorTextViewBackport({
    patchPath,
    spawnFn: async () => ({ code: 1, stderr: 'bad hunk', stdout: '' }),
    venvDir: root,
  })
  assert.equal(checkFail.state, 'failed')
  assert.match(checkFail.detail ?? '', /bad hunk/)

  const applyFail = await applySkillSpectorTextViewBackport({
    patchPath,
    spawnFn: async (_cmd, args) => {
      if (args.includes('--check')) {
        return { code: 0, stderr: '', stdout: '' }
      }
      return { code: 1, stderr: '', stdout: 'apply rejected' }
    },
    venvDir: root,
  })
  assert.equal(applyFail.state, 'failed')
  assert.match(applyFail.detail ?? '', /apply rejected/)

  const spawnThrowsError = await applySkillSpectorTextViewBackport({
    patchPath,
    spawnFn: async () => {
      throw new Error('git unavailable')
    },
    venvDir: root,
  })
  assert.equal(spawnThrowsError.state, 'failed')
  assert.equal(spawnThrowsError.detail, 'git unavailable')

  const spawnThrowsString = await applySkillSpectorTextViewBackport({
    patchPath,
    spawnFn: async () => {
      throw 'raw spawn error'
    },
    venvDir: root,
  })
  assert.equal(spawnThrowsString.state, 'failed')
  assert.equal(spawnThrowsString.detail, 'raw spawn error')

  const missingSymbols = await applySkillSpectorTextViewBackport({
    patchPath,
    spawnFn: async () => ({ code: 0, stderr: '', stdout: '' }),
    venvDir: root,
  })
  assert.equal(missingSymbols.state, 'failed')
  assert.match(missingSymbols.detail ?? '', /expected symbols are absent/)

  const applySuccess = await applySkillSpectorTextViewBackport({
    patchPath,
    spawnFn: async (_cmd, args) => {
      if (args.includes('--check')) {
        return { code: 0, stderr: '', stdout: '' }
      }
      writeFileSync(path.join(pkg, 'security_text_cache.py'), '')
      writeFileSync(
        path.join(pkg, 'artifacts.py'),
        'from skillspector.security_text_cache import current_security_text_cache\n',
      )
      return { code: 0, stderr: '', stdout: '' }
    },
    venvDir: root,
  })
  assert.equal(applySuccess.state, 'applied')
  assert.equal(isTextViewBackportApplied(site), true)

  const already = await applySkillSpectorTextViewBackport({
    patchPath,
    venvDir: root,
  })
  assert.equal(already.state, 'already-applied')
})
