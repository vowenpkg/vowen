import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { publishedReleaseCacheFindings } from '../../../../../.vowen/scripts/check/workflow-cache-modes-are-safe/release.mts'

describe('workflow-cache-modes-are-safe/release', () => {
  it('returns empty findings for non-release workflows or missing target job', () => {
    assert.deepEqual(publishedReleaseCacheFindings({}, undefined), [])
    assert.deepEqual(
      publishedReleaseCacheFindings({}, '.github/workflows/ci.yml'),
      [],
    )
    assert.deepEqual(
      publishedReleaseCacheFindings(
        { jobs: 'invalid' },
        '.github/workflows/publish-cargo.yml',
      ),
      [],
    )
    assert.deepEqual(
      publishedReleaseCacheFindings(
        { jobs: { publish: 'not-an-object' } },
        '.github/workflows/publish-cargo.yml',
      ),
      [],
    )
  })

  it('enforces literal empty MBX_REMOTE_URL at workflow, job, and step scope', () => {
    assert.deepEqual(
      publishedReleaseCacheFindings(
        {
          env: { MBX_REMOTE_URL: 'https://cache.example' },
          jobs: {
            publish: {
              steps: [
                'non-object-step',
                {
                  name: 'check',
                  env: { MBX_REMOTE_URL: 'https://override.example' },
                },
                {
                  env: { MBX_REMOTE_URL: '' },
                  run: 'cargo publish',
                },
              ],
            },
          },
        },
        '.github/workflows/publish-cargo.yml',
      ),
      [
        "publish: requires effective literal MBX_REMOTE_URL: ''",
        'publish: check overrides MBX_REMOTE_URL with a non-empty value',
      ],
    )

    assert.deepEqual(
      publishedReleaseCacheFindings(
        {
          env: 'ignored',
          jobs: {
            'napi-build': {
              env: { MBX_REMOTE_URL: '' },
              steps: 'not-an-array',
            },
          },
        },
        '.github/workflows/publish-npm-addons.yml',
      ),
      [],
    )
  })

  it('flags setup-rust-cache, non-local mr-boxington, and unsafe actions/cache paths', () => {
    const findings = publishedReleaseCacheFindings(
      {
        env: {
          CACHE_DIR: '.pnpm-store',
          UNRESOLVED_NUM: 42,
          MULTI_ENV: 'node_modules\r\n- .cargo/registry',
        },
        jobs: {
          'npm-publish': {
            env: { MBX_REMOTE_URL: '' },
            steps: [
              {
                name: 'rust-cache',
                uses: './.github/actions/setup-rust-cache',
              },
              {
                name: 'mbx-remote',
                uses: 'jdx/mr-boxington-action@v1',
                with: { backend: 'remote' },
              },
              {
                name: 'mbx-local',
                uses: 'jdx/mr-boxington@v1',
                with: { backend: 'local' },
              },
              {
                name: 'empty-cache',
                uses: 'actions/cache@v4',
              },
              {
                name: 'bad-paths',
                uses: 'actions/cache/restore@v4',
                env: {
                  MBX_PATH: 'cache/mr-boxington/data',
                },
                with: {
                  path: [
                    '$MBX_CACHE_DIR',
                    'target/release',
                    '${{ env.MBX_PATH }}',
                    '$CACHE_DIR',
                    '${{ env.MULTI_ENV }}',
                    '$UNRESOLVED_NUM',
                    '${{ env.MISSING_ENV }}',
                    '../.cargo/registry',
                    'node_modules/$UNKNOWN',
                    'dist/out',
                  ].join('\n'),
                },
              },
            ],
          },
        },
      },
      'template/base/universal/.github/workflows/publish-npm.yml',
    )

    assert.deepEqual(findings, [
      'npm-publish: rust-cache uses setup-rust-cache, which restores compiler output',
      'npm-publish: mbx-remote upstream MBX action requires with.backend: local',
      'npm-publish: empty-cache cache path is unresolved for compiler-output review',
      'npm-publish: bad-paths restores compiler output from cache path $MBX_CACHE_DIR',
      'npm-publish: bad-paths restores compiler output from cache path target/release',
      'npm-publish: bad-paths restores compiler output from cache path cache/mr-boxington/data',
      'npm-publish: bad-paths cache path is unresolved for compiler-output review: $UNRESOLVED_NUM',
      'npm-publish: bad-paths cache path is unresolved for compiler-output review: ${{ env.MISSING_ENV }}',
      'npm-publish: bad-paths cache path is unresolved for compiler-output review: ../.cargo/registry',
      'npm-publish: bad-paths cache path is unresolved for compiler-output review: node_modules/$UNKNOWN',
      'npm-publish: bad-paths cache path is unresolved for compiler-output review: dist/out',
    ])
  })

  it('parses restore CLI invocations with continuations, quotes, escapes, and separators', () => {
    const findings = publishedReleaseCacheFindings(
      {
        jobs: {
          publish: {
            env: {
              MBX_REMOTE_URL: '',
              DEP_PATH: '.cargo/git',
            },
            steps: [
              {
                run: [
                  'echo "unrelated"',
                  'node scripts/vowen/cache/restore.mts \\',
                  '  --path "$DEP_PATH" \\',
                  `  --path 'go/pkg/mod' \\`,
                  '  --path=rustup/downloads \\',
                  '  --path "" \\',
                  '  --note "a\\";|&b" \\',
                  `  --other 'x;y|z\\'; echo after-semicolon --path target/bad`,
                ].join('\n'),
              },
              {
                run: 'node "scripts/vowen/cache/restore.mts" --path target/debug && echo ok',
              },
              {
                run: "node 'scripts/vowen/cache/restore.mts'",
              },
              {
                run: 'node scripts/vowen/cache/restore.mts --path pnpm/store',
                env: { OTHER: '1' },
              },
            ],
          },
        },
      },
      '.github/workflows/publish-cargo.yml',
    )

    assert.deepEqual(findings, [
      'publish: step 2 restores compiler output from cache path target/debug',
      'publish: step 3 cache path is unresolved for compiler-output review',
    ])
  })
})
