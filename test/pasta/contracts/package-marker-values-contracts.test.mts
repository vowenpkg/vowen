import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { findUpPackageJson } from '../../../packages/pasta/src/packages/find.mts'

it('finds nearest caller package and custom workspace markers and respects explicit lookup boundaries', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-package-marker-'))
  try {
    const nested = path.join(root, 'workspace', 'src')
    mkdirSync(nested, { recursive: true })
    writeFileSync(path.join(root, 'package.json'), '{}')
    writeFileSync(path.join(root, 'workspace', 'package.json'), '{}')
    writeFileSync(path.join(root, 'workspace.marker'), 'caller workspace')
    const meta = { url: pathToFileURL(path.join(nested, 'entry.mjs')).href }
    expect(findUpPackageJson(meta)).toBe(
      path.join(root, 'workspace', 'package.json'),
    )
    expect(
      findUpPackageJson(meta, { names: ['workspace.marker'], stopAt: root }),
    ).toBe(path.join(root, 'workspace.marker'))
    expect(() =>
      findUpPackageJson(meta, { names: ['missing.marker'], stopAt: root }),
    ).toThrow(
      `findUpPackageJson: no missing.marker found between ${path.join(nested, 'entry.mjs')} and ${root}`,
    )
    expect(() =>
      findUpPackageJson(meta, {
        names: [`missing-${path.basename(root)}.marker`],
      }),
    ).toThrow('and filesystem root')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
