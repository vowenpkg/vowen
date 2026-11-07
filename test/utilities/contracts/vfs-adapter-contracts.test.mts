import { afterEach, expect, it, vi } from 'vitest'
const provider = vi.hoisted(() => ({
  vfs: undefined as
    | undefined
    | { has: ReturnType<typeof vi.fn>; extract: ReturnType<typeof vi.fn> },
}))
vi.mock(import('../../../catalog/utilities/exe/smol/vfs.mjs'), () => ({
  getSmolVfs: () => provider.vfs,
}))
import { cdxgenFromVfs } from '../../../catalog/utilities/external-tools/cdxgen/from-vfs.mjs'
import { janusFromVfs } from '../../../catalog/utilities/external-tools/janus/from-vfs.mjs'
import { opengrepFromVfs } from '../../../catalog/utilities/external-tools/opengrep/from-vfs.mjs'
import { sbtFromVfs } from '../../../catalog/utilities/external-tools/sbt/from-vfs.mjs'
import { skillspectorFromVfs } from '../../../catalog/utilities/external-tools/skillspector/from-vfs.mjs'
import { synpFromVfs } from '../../../catalog/utilities/external-tools/synp/from-vfs.mjs'
import { trivyFromVfs } from '../../../catalog/utilities/external-tools/trivy/from-vfs.mjs'
import { trufflehogFromVfs } from '../../../catalog/utilities/external-tools/trufflehog/from-vfs.mjs'
import { uvFromVfs } from '../../../catalog/utilities/external-tools/uv/from-vfs.mjs'

afterEach(() => {
  provider.vfs = undefined
})

// Test the JS boundary around an injected VFS capability; no native extraction is claimed.
it.each([
  { key: 'cdxgen', resolve: cdxgenFromVfs },
  { key: 'janus', resolve: janusFromVfs },
  { key: 'opengrep', resolve: opengrepFromVfs },
  { key: 'sbt-launch.jar', resolve: sbtFromVfs },
  { key: 'skillspector', resolve: skillspectorFromVfs },
  { key: 'synp', resolve: synpFromVfs },
  { key: 'trivy', resolve: trivyFromVfs },
  { key: 'trufflehog', resolve: trufflehogFromVfs },
  { key: 'uv', resolve: uvFromVfs },
])(
  'adapts only a present $key provider entry and preserves provider errors',
  async ({ key, resolve }) => {
    expect(await resolve()).toBeUndefined()
    provider.vfs = {
      has: vi.fn(() => false),
      extract: vi.fn(async () => `/caller/extracted/${key}`),
    }
    expect(await resolve()).toBeUndefined()
    expect(provider.vfs.has.mock.calls).toEqual([[key]])
    expect(provider.vfs.extract).not.toHaveBeenCalled()
    provider.vfs.has.mockReturnValue(true)
    expect(await resolve()).toEqual({
      path: `/caller/extracted/${key}`,
      source: 'vfs',
      ...(key === 'sbt-launch.jar' ? { isJar: true } : {}),
    })
    expect(provider.vfs.extract.mock.calls).toEqual([[key]])
    const failure = new Error('VFS extraction failure')
    provider.vfs.extract.mockRejectedValue(failure)
    await expect(resolve()).rejects.toBe(failure)
  },
)
