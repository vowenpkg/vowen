import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  STATUSLINE_RENDER,
  STATUSLINE_RENDER_MANIFEST_RELS,
  STATUSLINE_RENDER_REL_DIR,
  statuslineRenderFileName,
  statuslineRenderRelPath,
} from '../../../../.vowen/scripts/statusline/render.mts'

describe('statusline/render', () => {
  it('formats binary filenames with optional libc and windows extension', () => {
    assert.equal(
      statuslineRenderFileName('darwin', 'arm64'),
      'statusline-render-darwin-arm64',
    )
    assert.equal(
      statuslineRenderFileName('linux', 'x64', { libc: 'musl' }),
      'statusline-render-linux-x64-musl',
    )
    assert.equal(
      statuslineRenderFileName('win32', 'x64'),
      'statusline-render-win32-x64.exe',
    )
  })

  it('builds bundle-relative paths and manifest entries consistently', () => {
    assert.equal(
      STATUSLINE_RENDER_REL_DIR,
      '.claude/hooks/vowen/_dist/statusline',
    )
    assert.equal(
      statuslineRenderRelPath('linux', 'arm64'),
      '.claude/hooks/vowen/_dist/statusline/statusline-render-linux-arm64',
    )
    assert.equal(
      statuslineRenderRelPath('linux', 'x64', { libc: 'musl' }),
      '.claude/hooks/vowen/_dist/statusline/statusline-render-linux-x64-musl',
    )

    assert.deepEqual(
      STATUSLINE_RENDER.map(entry => [entry.platform, entry.arch]),
      [
        ['darwin', 'arm64'],
        ['linux', 'arm64'],
        ['linux', 'x64'],
        ['win32', 'x64'],
      ],
    )
    assert.deepEqual(
      STATUSLINE_RENDER_MANIFEST_RELS,
      STATUSLINE_RENDER.map(
        entry => `${STATUSLINE_RENDER_REL_DIR}/${entry.fileName}`,
      ),
    )
  })
})
