import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  detectRequiredPublishEnvironments,
  ensurePublishEnvironments,
} from '../../.vowen/scripts/lint-github-settings/environments.mts'
import {
  applyGithubUiSettings,
  connectionArgs,
  findNearbySaveRef,
  findSnapshotRef,
  repoSettingsUrl,
} from '../../scripts/setup/github-ui-settings.mts'

describe('setup/github-ui-settings', () => {
  it('validates repository slugs and builds settings URLs', () => {
    expect(repoSettingsUrl('aiahpkg/aiah')).toBe(
      'https://github.com/aiahpkg/aiah/settings',
    )
    expect(() => repoSettingsUrl('bad/slug/extra')).toThrow(/Invalid GitHub/)
    expect(() => repoSettingsUrl('../evil')).toThrow(/Invalid GitHub/)
  })

  it('builds connection arguments for cdp, profile, and auto-connect', () => {
    expect(connectionArgs({})).toEqual(['--auto-connect'])
    expect(connectionArgs({ cdp: 'http://127.0.0.1:9222' })).toEqual([
      '--cdp',
      'http://127.0.0.1:9222',
    ])
    expect(connectionArgs({ profile: 'Default' })).toEqual([
      '--profile',
      'Default',
      '--headed',
    ])
  })

  it('parses snapshot refs and nearby Save button refs', () => {
    const snap = [
      '- checkbox "Commit comments" [checked] [ref=e12]',
      '- spinbutton "Maximum open pull requests per user" [ref=e40]',
      '- button "Save" [ref=e41]',
    ].join('\n')
    expect(findSnapshotRef(snap, /checkbox.*commit comments/iu)).toEqual({
      line: '- checkbox "Commit comments" [checked] [ref=e12]',
      ref: '@e12',
    })
    expect(findNearbySaveRef(snap, '@e40')).toBe('@e41')
  })

  it('unchecks commit comments and sets max PRs to 5', () => {
    const calls: string[][] = []
    const snap = [
      '- checkbox "Commit comments" [checked] [ref=e12]',
      '- spinbutton "Maximum open pull requests per user" [ref=e40]',
      '- button "Save" [ref=e41]',
    ].join('\n')
    const result = applyGithubUiSettings('aiahpkg/aiah', {
      maxPrs: 5,
      run: (_file, args) => {
        calls.push([...args])
        if (args.includes('snapshot')) {
          return snap
        }
        return ''
      },
    })
    expect(result).toEqual({
      commitComments: 'disabled',
      maxPrs: 'updated',
      repository: 'aiahpkg/aiah',
      status: 'applied',
      url: 'https://github.com/aiahpkg/aiah/settings',
    })
    expect(calls).toEqual([
      ['--auto-connect', 'open', 'https://github.com/aiahpkg/aiah/settings'],
      ['--auto-connect', 'snapshot', '-i'],
      ['--auto-connect', 'uncheck', '@e12'],
      ['--auto-connect', 'snapshot', '-i'],
      ['--auto-connect', 'fill', '@e40', '5'],
      ['--auto-connect', 'click', '@e41'],
    ])
  })

  it('stops cleanly when GitHub requires authentication or sudo', () => {
    const result = applyGithubUiSettings('aiahpkg/aiah', {
      run: (_file, args) =>
        args.includes('snapshot')
          ? '- heading "Confirm access" [ref=e1]\n- button "Use passkey" [ref=e2]'
          : '',
    })
    expect(result.status).toBe('auth-required')
  })

  it('falls back to manual status when agent-browser cannot connect', () => {
    const result = applyGithubUiSettings('aiahpkg/aiah', {
      run: () => {
        throw new Error('No running Chrome instance found')
      },
    })
    expect(result.status).toBe('manual')
  })

  it('detects and provisions canonical publish environments from workflows', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-envs-'))
    try {
      const wfDir = path.join(tmp, '.github', 'workflows')
      mkdirSync(wfDir, { recursive: true })
      writeFileSync(
        path.join(wfDir, 'publish-npm.yml'),
        'jobs:\n  publish:\n    environment: publish-npm\n',
      )
      writeFileSync(
        path.join(wfDir, 'publish-cargo.yml'),
        'jobs:\n  publish:\n    environment: publish-cargo\n',
      )
      writeFileSync(
        path.join(wfDir, 'publish-go.yml'),
        'jobs:\n  publish:\n    environment: go-publish\n',
      )
      expect(detectRequiredPublishEnvironments(tmp)).toEqual([
        'go-publish',
        'publish-cargo',
        'publish-npm',
      ])
      const calls: string[] = []
      const res = ensurePublishEnvironments('aiahpkg/aiah', {
        repoRoot: tmp,
        run: (method, endpoint) => {
          calls.push(`${method} ${endpoint}`)
          return true
        },
      })
      expect(res).toEqual({
        actionsShaPinning: true,
        created: ['go-publish', 'publish-cargo', 'publish-npm'],
        failed: [],
      })
      expect(calls).toEqual([
        'PUT repos/aiahpkg/aiah/actions/permissions',
        'PUT repos/aiahpkg/aiah/environments/go-publish',
        'POST repos/aiahpkg/aiah/environments/go-publish/deployment-branch-policies',
        'PUT repos/aiahpkg/aiah/environments/publish-cargo',
        'POST repos/aiahpkg/aiah/environments/publish-cargo/deployment-branch-policies',
        'PUT repos/aiahpkg/aiah/environments/publish-npm',
        'POST repos/aiahpkg/aiah/environments/publish-npm/deployment-branch-policies',
      ])
    } finally {
      rmSync(tmp, { force: true, recursive: true })
    }
  })
})
