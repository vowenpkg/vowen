import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { type TestContext } from 'node:test'

import {
  healSecurityLayer,
  resolveSelfHealFindings,
  selfHealPaths,
  urlHandlerPointsElsewhere,
  type SelfHealFinding,
} from '../../../../.vowen/scripts/prepare/self-heal.mts'

function createTempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'self-heal-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('urlHandlerPointsElsewhere detects missing, regular, local, and external handlers', t => {
  const tmp = createTempDir(t)
  const repoRoot = path.join(tmp, 'repo')
  const siblingRepo = path.join(tmp, 'repo-other')
  mkdirSync(path.join(repoRoot, 'bin'), { recursive: true })
  mkdirSync(path.join(siblingRepo, 'bin'), { recursive: true })

  const insideTarget = path.join(repoRoot, 'bin', 'vowen-url-action')
  const outsideTarget = path.join(siblingRepo, 'bin', 'vowen-url-action')
  writeFileSync(insideTarget, '#!/bin/sh\n')
  writeFileSync(outsideTarget, '#!/bin/sh\n')

  const missingPath = path.join(tmp, 'missing-handler')
  assert.equal(urlHandlerPointsElsewhere(missingPath, repoRoot), false)

  const regularPath = path.join(tmp, 'regular-handler')
  writeFileSync(regularPath, '#!/bin/sh\n')
  assert.equal(urlHandlerPointsElsewhere(regularPath, repoRoot), false)

  const localLink = path.join(tmp, 'local-link')
  symlinkSync(insideTarget, localLink)
  assert.equal(urlHandlerPointsElsewhere(localLink, repoRoot), false)

  const externalLink = path.join(tmp, 'external-link')
  symlinkSync(outsideTarget, externalLink)
  assert.equal(urlHandlerPointsElsewhere(externalLink, repoRoot), true)
})

test('resolveSelfHealFindings reports missing or moved url-scheme and missing tls-trust', t => {
  const tmp = createTempDir(t)
  const repoRoot = path.join(tmp, 'repo')
  const otherRoot = path.join(tmp, 'other')
  mkdirSync(path.join(repoRoot, 'bin'), { recursive: true })
  mkdirSync(path.join(otherRoot, 'bin'), { recursive: true })

  const repoAction = path.join(repoRoot, 'bin', 'vowen-url-action')
  const otherAction = path.join(otherRoot, 'bin', 'vowen-url-action')
  writeFileSync(repoAction, '#!/bin/sh\n')
  writeFileSync(otherAction, '#!/bin/sh\n')

  const missingHandler = path.join(tmp, 'missing-app')
  const tlsState = path.join(tmp, 'state.json')
  const tlsBundle = path.join(tmp, 'ca-bundle.pem')

  const bothMissing = resolveSelfHealFindings({
    repoRoot,
    tlsTrustBundlePath: tlsBundle,
    tlsTrustStatePath: tlsState,
    urlHandlerAppPath: missingHandler,
  })
  assert.deepEqual(bothMissing, [
    {
      detail:
        'the x-vowen-security--vowen:// handler is not registered, so a click on a vowen link goes nowhere',
      script: '.vowen/scripts/setup/url-scheme.mts',
      step: 'url-scheme',
    },
    {
      detail:
        'the filtered TLS trust state or replacement bundle is missing, so downloads can use unfiltered roots',
      script: '.vowen/scripts/setup/tls/run.mts',
      step: 'tls-trust',
    },
  ])

  const movedHandler = path.join(tmp, 'moved-app')
  symlinkSync(otherAction, movedHandler)
  const movedOnly = resolveSelfHealFindings({
    repoRoot,
    urlHandlerAppPath: movedHandler,
  })
  assert.deepEqual(movedOnly, [
    {
      detail:
        'the x-vowen-security--vowen:// handler names a different checkout, so a click launches nothing',
      script: '.vowen/scripts/setup/url-scheme.mts',
      step: 'url-scheme',
    },
  ])

  const localHandler = path.join(tmp, 'local-app')
  symlinkSync(repoAction, localHandler)

  // Only one TLS path provided -> TLS check is skipped.
  assert.deepEqual(
    resolveSelfHealFindings({
      repoRoot,
      tlsTrustStatePath: tlsState,
      urlHandlerAppPath: localHandler,
    }),
    [],
  )

  // State exists, bundle missing -> tls-trust finding.
  writeFileSync(tlsState, '{}')
  const missingBundle = resolveSelfHealFindings({
    repoRoot,
    tlsTrustBundlePath: tlsBundle,
    tlsTrustStatePath: tlsState,
    urlHandlerAppPath: localHandler,
  })
  assert.equal(missingBundle.length, 1)
  assert.equal(missingBundle[0]?.step, 'tls-trust')

  // Both TLS files exist -> healthy.
  writeFileSync(tlsBundle, 'PEM')
  assert.deepEqual(
    resolveSelfHealFindings({
      repoRoot,
      tlsTrustBundlePath: tlsBundle,
      tlsTrustStatePath: tlsState,
      urlHandlerAppPath: localHandler,
    }),
    [],
  )
})

test('selfHealPaths resolves standard .vowen security paths under homeDir', () => {
  const homeDir = path.join(os.tmpdir(), 'example-home')
  assert.deepEqual(selfHealPaths(homeDir), {
    tlsTrustBundlePath: path.join(
      homeDir,
      '.vowen',
      'tls-trust',
      'ca-bundle.pem',
    ),
    tlsTrustStatePath: path.join(homeDir, '.vowen', 'tls-trust', 'state.json'),
    urlHandlerAppPath: path.join(
      homeDir,
      '.vowen',
      'app',
      'vowen-url-handler.app',
      'Contents',
      'MacOS',
      'vowen-url-handler',
    ),
  })
})

test('healSecurityLayer runs findings sequentially and returns only succeeded steps', async () => {
  const emptyCalls: string[] = []
  assert.deepEqual(
    await healSecurityLayer([], async step => {
      emptyCalls.push(step)
      return true
    }),
    [],
  )
  assert.deepEqual(emptyCalls, [])

  const findings: SelfHealFinding[] = [
    {
      detail: 'first',
      script: '.vowen/scripts/setup/url-scheme.mts',
      step: 'url-scheme',
    },
    {
      detail: 'second',
      script: '.vowen/scripts/setup/tls/run.mts',
      step: 'tls-trust',
    },
    {
      detail: 'third',
      script: '.vowen/scripts/setup/extra.mts',
      step: 'extra',
    },
  ]

  const invocations: Array<{ args: string[]; cmd: string; step: string }> = []
  const healed = await healSecurityLayer(findings, async (step, cmd, args) => {
    invocations.push({ args, cmd, step })
    return step !== 'tls-trust'
  })

  assert.deepEqual(invocations, [
    {
      args: ['.vowen/scripts/setup/url-scheme.mts'],
      cmd: process.execPath,
      step: 'url-scheme',
    },
    {
      args: ['.vowen/scripts/setup/tls/run.mts'],
      cmd: process.execPath,
      step: 'tls-trust',
    },
    {
      args: ['.vowen/scripts/setup/extra.mts'],
      cmd: process.execPath,
      step: 'extra',
    },
  ])
  assert.deepEqual(healed, ['url-scheme', 'extra'])
})
