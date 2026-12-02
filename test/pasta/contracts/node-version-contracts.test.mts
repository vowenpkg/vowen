import { expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  version: 'v0.0.0',
  send: undefined as unknown,
}))
vi.mock(import('../../../packages/pasta/src/node/process.mts'), () => ({
  getNodeProcess: () => ({
    version: runtime.version,
    execPath: '/caller/node',
    send: runtime.send,
  }),
}))

// These are supplied version capabilities, not claims of executing each Node release.
it.each([
  {
    version: 'v18.20.1',
    major: 18,
    minor: 20,
    patch: 1,
    sigusr: false,
    requireEsm: false,
    run: false,
    strip: false,
  },
  {
    version: 'v20.0.0',
    major: 20,
    minor: 0,
    patch: 0,
    sigusr: false,
    requireEsm: false,
    run: false,
    strip: false,
  },
  {
    version: 'v21.0.0',
    major: 21,
    minor: 0,
    patch: 0,
    sigusr: false,
    requireEsm: false,
    run: false,
    strip: false,
  },
  {
    version: 'v22.5.0',
    major: 22,
    minor: 5,
    patch: 0,
    sigusr: false,
    requireEsm: false,
    run: false,
    strip: false,
  },
  {
    version: 'v22.6.0',
    major: 22,
    minor: 6,
    patch: 0,
    sigusr: false,
    requireEsm: false,
    run: false,
    strip: true,
  },
  {
    version: 'v22.11.0',
    major: 22,
    minor: 11,
    patch: 0,
    sigusr: false,
    requireEsm: false,
    run: true,
    strip: true,
  },
  {
    version: 'v22.12.0',
    major: 22,
    minor: 12,
    patch: 0,
    sigusr: false,
    requireEsm: true,
    run: true,
    strip: true,
  },
  {
    version: 'v22.14.0',
    major: 22,
    minor: 14,
    patch: 0,
    sigusr: true,
    requireEsm: true,
    run: true,
    strip: true,
  },
  {
    version: 'v23.6.0',
    major: 23,
    minor: 6,
    patch: 0,
    sigusr: false,
    requireEsm: true,
    run: true,
    strip: true,
  },
  {
    version: 'v23.7.0',
    major: 23,
    minor: 7,
    patch: 0,
    sigusr: true,
    requireEsm: true,
    run: true,
    strip: true,
  },
  {
    version: 'v24.7.0',
    major: 24,
    minor: 7,
    patch: 0,
    sigusr: false,
    requireEsm: true,
    run: true,
    strip: true,
  },
  {
    version: 'v24.8.0',
    major: 24,
    minor: 8,
    patch: 0,
    sigusr: true,
    requireEsm: true,
    run: true,
    strip: true,
  },
])(
  'selects version capabilities and exact cached flags for $version',
  async model => {
    runtime.version = model.version
    runtime.send = undefined
    vi.resetModules()
    const subject =
      await import('../../../packages/pasta/src/constants/node.mts')
    expect(subject.getNodeVersion()).toBe(model.version)
    expect(subject.getExecPath()).toBe('/caller/node')
    expect(subject.getNodeMajorVersion()).toBe(model.major)
    expect(subject.getNodeMinorVersion()).toBe(model.minor)
    expect(subject.getNodePatchVersion()).toBe(model.patch)
    expect(subject.supportsNodeDisableSigusr1Flag()).toBe(model.sigusr)
    expect(subject.supportsNodeRequireModule()).toBe(model.requireEsm)
    expect(subject.supportsNodeRun()).toBe(model.run)
    expect(subject.supportsNodeStripTypes()).toBe(model.strip)
    expect(subject.supportsNodeCompileCacheApi()).toBe(model.major >= 24)
    expect(subject.supportsNodeCompileCacheEnvVar()).toBe(model.major >= 22)
    expect(subject.supportsNodeDisableWarningFlag()).toBe(model.major >= 21)
    expect(subject.supportsNodePermissionFlag()).toBe(model.major >= 20)
    expect(subject.supportsNodeStripTypesDefault()).toBe(model.major >= 24)
    expect(subject.supportsProcessSend()).toBe(false)
    const grants =
      model.major >= 24
        ? ['--allow-fs-read=*', '--allow-fs-write=*', '--allow-child-process']
        : []
    expect(subject.getNodePermissionFlags()).toEqual(grants)
    const hardening = ['--disable-proto=delete']
    if (model.major >= 24) {
      hardening.push('--permission', ...grants)
    } else if (model.major >= 20) {
      hardening.push('--experimental-permission')
    }
    if (model.major >= 22) {
      hardening.push('--force-node-api-uncaught-exceptions-policy')
    }
    expect(subject.getNodeHardenFlags()).toEqual(hardening)
    expect(subject.getNodeDisableSigusr1Flags()).toEqual([
      model.sigusr ? '--disable-sigusr1' : '--no-inspect',
    ])
    expect(subject.getNodeNoWarningsFlags()).toEqual([
      '--no-warnings',
      '--no-deprecation',
    ])
    for (const getter of [
      subject.getNodeHardenFlags,
      subject.getNodePermissionFlags,
      subject.getNodeNoWarningsFlags,
      subject.getNodeDisableSigusr1Flags,
    ]) {
      expect(getter()).toBe(getter())
    }
  },
)

it('reports an IPC send capability supplied by the embedding runtime', async () => {
  runtime.version = 'v24.8.0'
  runtime.send = vi.fn()
  vi.resetModules()
  const subject = await import('../../../packages/pasta/src/constants/node.mts')
  expect(subject.supportsProcessSend()).toBe(true)
})

it.each(['', 'v', 'vbad', 'v1'])(
  'keeps documented fallback parsing for incomplete version %s',
  async version => {
    runtime.version = version
    vi.resetModules()
    const subject =
      await import('../../../packages/pasta/src/constants/node.mts')
    expect(subject.getNodeMajorVersion()).toBe(version === 'v1' ? 1 : 0)
    expect(subject.getNodeMinorVersion()).toBe(0)
    expect(subject.getNodePatchVersion()).toBe(0)
  },
)
