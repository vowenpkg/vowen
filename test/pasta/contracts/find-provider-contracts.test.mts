import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
const capability = vi.hoisted(() => ({ findUp: vi.fn() }))
vi.mock(import('../../../packages/pasta/src/exe/smol/path.mts'), () => ({
  getSmolPath: () => capability,
}))
import { findUpSync } from '../../../packages/pasta/src/fs/find.mts'
afterEach(() => capability.findUp.mockReset())

it('forwards an expressible unbounded find-up request to an injected provider and normalizes its result', () => {
  const names = Object.freeze(['package.json', 'workspace.marker'])
  capability.findUp.mockReturnValue('C:\\caller\\package.json')
  expect(
    findUpSync(names, { cwd: '/caller/project', onlyDirectories: true }),
  ).toBe('C:/caller/package.json')
  expect(capability.findUp.mock.calls).toEqual([
    [path.resolve('/caller/project'), names, { onlyDirectories: true }],
  ])
  expect(capability.findUp.mock.calls[0][1]).toBe(names)
  capability.findUp.mockReturnValue(undefined)
  expect(findUpSync('absent', { cwd: '/caller/project' })).toBeUndefined()
})

it('uses the real filesystem walker for bounded searches even when the injected provider exists', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-find-boundary-'))
  try {
    const marker = path.join(root, 'workspace.marker')
    writeFileSync(marker, 'caller marker')
    expect(findUpSync('workspace.marker', { cwd: root, stopAt: root })).toBe(
      marker,
    )
    expect(capability.findUp).not.toHaveBeenCalled()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
