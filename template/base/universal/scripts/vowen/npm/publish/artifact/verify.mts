import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { safeDelete } from '@fleet/lib-stable/fs/safe'

import { inspectNpmArtifactPackage } from './package.mts'
import type { NpmArtifactPackageAdapters } from './package.mts'
import { readNpmArtifactEnvelope } from './read.mts'
import type {
  NpmArtifactEnvelope,
  NpmArtifactTransport,
  NpmSelectedArtifact,
} from './read.mts'
import {
  validateNpmArtifactReceipt,
  validateNpmArtifactReceiptExpectation,
} from './receipt.mts'
import type {
  NpmArtifactReceiptExpectation,
  ValidatedNpmArtifactReceipt,
} from './receipt.mts'

export interface NpmReleaseArtifactExpectation
  extends NpmSelectedArtifact, NpmArtifactReceiptExpectation {}

export interface NpmReleaseArtifactOptions {
  transport?: NpmArtifactTransport | undefined
  inspectPackage?: typeof inspectNpmArtifactPackage | undefined
  packageAdapters?: NpmArtifactPackageAdapters | undefined
  readEnvelope?: typeof readNpmArtifactEnvelope | undefined
}

export interface VerifiedNpmReleaseArtifact {
  packageBytes: Buffer
  verifierBytes: Buffer
  receipt: ValidatedNpmArtifactReceipt
}

export async function readNpmReleaseArtifact(
  expected: NpmReleaseArtifactExpectation,
  options?: NpmReleaseArtifactOptions | undefined,
): Promise<VerifiedNpmReleaseArtifact> {
  let directory: string | undefined
  let result: VerifiedNpmReleaseArtifact | undefined
  let failure: Error | undefined
  try {
    const normalizedOptions = { __proto__: null, ...options }
    const normalizedExpected = {
      ...expected,
      sourceSha: expected.sourceSha.toLowerCase(),
    }
    validateNpmArtifactReceiptExpectation(normalizedExpected)
    const readEnvelope =
      normalizedOptions.readEnvelope ?? readNpmArtifactEnvelope
    const envelope: NpmArtifactEnvelope = await readEnvelope(
      normalizedExpected,
      normalizedOptions.transport,
    )
    directory = await mkdtemp(path.join(os.tmpdir(), 'npm-release-package-'))
    const tarballPath = path.join(directory, 'package.tgz')
    await writeFile(tarballPath, envelope.packageBytes, {
      flag: 'wx',
      mode: 0o600,
    })
    const inspectPackage =
      normalizedOptions.inspectPackage ?? inspectNpmArtifactPackage
    const inspected = inspectPackage(
      tarballPath,
      normalizedExpected,
      normalizedOptions.packageAdapters,
    )
    const receipt = validateNpmArtifactReceipt(
      envelope.receipt,
      normalizedExpected,
      {
        package: envelope.packageBytes,
        verifier: envelope.verifierBytes,
        darwinBinaries: inspected.darwinBinaries,
      },
    )
    result = {
      packageBytes: envelope.packageBytes,
      verifierBytes: envelope.verifierBytes,
      receipt,
    }
  } catch {
    failure = new Error('Cannot verify the selected npm release artifact.')
  }
  if (directory !== undefined) {
    try {
      await safeDelete(directory)
    } catch {
      failure = new Error('Cannot remove temporary npm release package files.')
    }
  }
  if (failure) {
    throw failure
  }
  if (!result) {
    throw new Error('Cannot verify the selected npm release artifact.')
  }
  return result
}
