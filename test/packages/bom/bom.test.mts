import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  SbomGenerationError,
  aggregateSboms,
  detectWorkspaces,
  findBomAnomalies,
  generateSbom,
  getSbomCapabilities,
  runBomCli,
} from '../../../packages/bom/index.mts'

function makeFixtureRepo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-bom-test-'))
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  return root
}

describe('@vowen/bom SBOM generation', () => {
  it('generates CycloneDX 1.6 and SPDX 2.3 from npm, pnpm, yarn, bun, and package.json', async () => {
    // 1. npm package-lock.json (with dev & optional & hashes)
    const npmDir = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: '@vowen/demo',
        version: '1.0.0',
        license: 'MIT',
      }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': {
            dependencies: { lodash: '^4.17.21' },
            devDependencies: { vitest: '5.1.2' },
          },
          'node_modules/lodash': {
            version: '4.17.21',
            integrity: 'sha512-AQID',
            license: 'MIT',
          },
          'node_modules/vitest': {
            version: '5.1.2',
            dev: true,
            integrity: 'sha256-BAUG',
          },
          'node_modules/fsevents': {
            version: '2.3.3',
            optional: true,
            integrity: 'sha1-BwgJ',
          },
        },
      }),
    })
    try {
      const cdx = await generateSbom(npmDir, { deterministic: true })
      assert.equal(cdx.format, 'cyclonedx')
      assert.equal(cdx.document.bomFormat, 'CycloneDX')
      assert.equal(cdx.document.specVersion, '1.6')
      assert.equal(
        cdx.document.metadata.component?.purl,
        'pkg:npm/%40vowen/demo@1.0.0',
      )
      assert.equal(cdx.summary.components, 3)
      assert.equal(cdx.summary.edges, 2)

      // Deterministic repeat produces identical serialNumber
      const cdx2 = await generateSbom(npmDir, { deterministic: true })
      assert.equal(cdx.document.serialNumber, cdx2.document.serialNumber)

      // Exclude dev dependencies
      const prodOnly = await generateSbom(npmDir, { includeDev: false })
      assert.equal(prodOnly.summary.components, 2)

      // SPDX 2.3 conversion
      const spdx = await generateSbom(npmDir, {
        format: 'spdx',
        deterministic: true,
      })
      assert.equal(spdx.format, 'spdx')
      assert.equal(spdx.document.spdxVersion, 'SPDX-2.3')
      assert.ok(
        spdx.document.packages.some(
          p => p.externalRefs[0]?.referenceLocator === 'pkg:npm/lodash@4.17.21',
        ),
      )
      assert.ok(
        spdx.document.relationships.some(
          r => r.relationshipType === 'DEPENDS_ON',
        ),
      )
    } finally {
      rmSync(npmDir, { recursive: true, force: true })
    }

    // 2. pnpm-lock.yaml + pnpm-workspace.yaml
    const pnpmDir = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: 'ws-root',
        version: '0.1.0',
        dependencies: { '@vowen/purl': '0.1.0' },
        devDependencies: { oxlint: '1.97.0' },
      }),
      'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
      'pnpm-lock.yaml': [
        'lockfileVersion: "9.0"',
        'packages:',
        "  '@vowen/purl@0.1.0':",
        '    resolution: {integrity: sha512-AQID}',
        '  oxlint@1.97.0:',
        '    dev: true',
        '    optional: false',
        '  /ignored@file:../x:',
        'snapshots:',
        '  oxlint@1.97.0: {}',
      ].join('\n'),
      'packages/sub/package.json': JSON.stringify({
        name: '@ws/sub',
        version: '0.2.0',
        dependencies: { chalk: '^5.3.0' },
      }),
    })
    try {
      const ws = detectWorkspaces(pnpmDir)
      assert.equal(ws.isWorkspace, true)
      assert.equal(ws.members.length, 1)
      const res = await generateSbom(pnpmDir, { scope: 'workspace' })
      assert.ok(
        res.document.components.some(
          c => c.purl === 'pkg:npm/%40vowen/purl@0.1.0',
        ),
      )
      assert.ok(
        res.document.components.some(c => c.purl === 'pkg:npm/chalk@5.3.0'),
      )
      assert.equal(res.summary.selectedProjects, 2)
    } finally {
      rmSync(pnpmDir, { recursive: true, force: true })
    }

    // 3. yarn.lock
    const yarnDir = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'yarn-app', version: '1.0.0' }),
      'yarn.lock': [
        '# yarn lockfile v1',
        '"@scope/pkg@npm:^1.0.0", "@scope/pkg@^1.0.0":',
        '  version "1.2.3"',
        '  integrity sha512-AQID',
      ].join('\n'),
    })
    try {
      const res = await generateSbom(yarnDir)
      assert.equal(res.summary.ecosystems[0], 'yarn')
      assert.equal(
        res.document.components[0]?.purl,
        'pkg:npm/%40scope/pkg@1.2.3',
      )
    } finally {
      rmSync(yarnDir, { recursive: true, force: true })
    }

    // 4. bun.lock (JSONC with comments & trailing comma)
    const bunDir = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'bun-app', version: '1.0.0' }),
      'bun.lock': [
        '{',
        '  // bun lockfile',
        '  "packages": {',
        '    "zod": ["zod@3.24.1", "", {}, "sha512-AQID"],',
        '  },',
        '}',
      ].join('\n'),
    })
    try {
      const res = await generateSbom(bunDir)
      assert.equal(res.summary.ecosystems[0], 'bun')
      assert.equal(res.document.components[0]?.purl, 'pkg:npm/zod@3.24.1')
    } finally {
      rmSync(bunDir, { recursive: true, force: true })
    }
  })

  it('parses Cargo, Go, PyPI, Maven, Gradle, RubyGems, Composer, NuGet, Swift, Hex, and CocoaPods', async () => {
    const polyDir = makeFixtureRepo({
      'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
      'crates/core/Cargo.toml': '[package]\nname = "core"\n',
      'Cargo.lock': [
        '[[package]]',
        'name = "app"',
        'version = "0.1.0"',
        'dependencies = [',
        ' "serde 1.0.215",',
        ']',
        '[[package]]',
        'name = "serde"',
        'version = "1.0.215"',
        'checksum = "deadbeef"',
      ].join('\n'),
      'go.mod': [
        'module github.com/vowenpkg/tool',
        'go 1.23',
        'require (',
        '  golang.org/x/sync v0.10.0 // indirect',
        ')',
        'require github.com/google/go-cmp v0.6.0',
      ].join('\n'),
      'uv.lock': '[[package]]\nname = "Django_Core"\nversion = "5.1.0"\n',
      'pom.xml':
        '<project><dependencies><dependency><groupId>org.junit</groupId><artifactId>junit</artifactId><version>5.11.0</version></dependency></dependencies></project>',
      'gradle.lockfile':
        '# lock\ncom.google.guava:guava:33.3.1=compileClasspath\nempty=\n',
      'Gemfile.lock':
        'GEM\n  specs:\n    rack (3.1.8)\n      webrick (~> 1.8)\nPLATFORMS\n  ruby\n',
      'composer.lock': JSON.stringify({
        packages: [{ name: 'symfony/console', version: '7.2.0' }],
        'packages-dev': [{ name: 'phpunit/phpunit', version: '11.4.0' }],
      }),
      'packages.lock.json': JSON.stringify({
        dependencies: { 'net9.0': { Serilog: { resolved: '4.1.0' } } },
      }),
      'Package.resolved': JSON.stringify({
        pins: [
          {
            identity: 'swift-log',
            location: 'https://github.com/apple/swift-log.git',
            state: { version: '1.6.1' },
          },
        ],
      }),
      'mix.lock':
        '%{\n  "jason": {:hex, :jason, "1.4.4", "abc", [:mix], [], "hexpm", "def"},\n}\n',
      'Podfile.lock':
        'PODS:\n  - Alamofire/Core (5.9.1)\nDEPENDENCIES:\n  - Alamofire\n',
    })
    try {
      const res = await generateSbom(polyDir, { specVersion: '1.5' })
      assert.equal(res.document.specVersion, '1.5')
      const purls = new Set(res.document.components.map(c => c.purl))
      assert.ok(purls.has('pkg:cargo/serde@1.0.215'))
      assert.ok(purls.has('pkg:golang/golang.org/x/sync@v0.10.0'))
      assert.ok(purls.has('pkg:pypi/django-core@5.1.0'))
      assert.ok(purls.has('pkg:maven/org.junit/junit@5.11.0'))
      assert.ok(purls.has('pkg:maven/com.google.guava/guava@33.3.1'))
      assert.ok(purls.has('pkg:gem/rack@3.1.8'))
      assert.ok(purls.has('pkg:composer/symfony/console@7.2.0'))
      assert.ok(purls.has('pkg:composer/phpunit/phpunit@11.4.0'))
      assert.ok(purls.has('pkg:nuget/Serilog@4.1.0'))
      assert.ok(purls.has('pkg:swift/github.com/apple/swift-log@1.6.1'))
      assert.ok(purls.has('pkg:hex/jason@1.4.4'))
      assert.ok(purls.has('pkg:cocoapods/Alamofire@5.9.1'))

      // SPDX without rootComponent on single-eco filter
      const spdxCargo = await generateSbom(polyDir, {
        format: 'spdx',
        ecosystems: ['cargo'],
        scope: 'project',
      })
      assert.ok(
        spdxCargo.document.relationships.some(
          r => r.relationshipType === 'DESCRIBES',
        ),
      )
    } finally {
      rmSync(polyDir, { recursive: true, force: true })
    }

    // requirements.txt fallback for Python
    const pyReqDir = makeFixtureRepo({
      'requirements.txt':
        '# pinned\nrequests[security]==2.32.3\n-r other.txt\n',
    })
    try {
      const res = await generateSbom(pyReqDir)
      assert.equal(res.document.components[0]?.purl, 'pkg:pypi/requests@2.32.3')
    } finally {
      rmSync(pyReqDir, { recursive: true, force: true })
    }
  })

  it('handles anomalies, aggregation, validation errors, aborts, and CLI flags', async () => {
    const caps = getSbomCapabilities()
    assert.ok(caps.ecosystems.includes('pnpm'))
    assert.deepEqual(caps.formats, ['cyclonedx', 'spdx'])

    const anomalies = findBomAnomalies([
      {
        type: 'library',
        'bom-ref': 'pkg:npm/a@1.0.0',
        name: 'a',
        version: '1.0.0',
        purl: 'pkg:npm/a@1.0.0',
      },
      {
        type: 'library',
        'bom-ref': 'pkg:npm/a@2.0.0',
        name: 'a',
        version: '2.0.0',
        purl: 'pkg:npm/a@2.0.0',
      },
      { type: 'library', 'bom-ref': 'pkg:npm/b', name: 'b', purl: 'pkg:npm/b' },
      { type: 'library', 'bom-ref': 'bad', name: 'bad', purl: 'not-a-purl' },
    ])
    assert.deepEqual(
      anomalies.map(a => a.kind),
      ['missing-version', 'invalid-purl', 'duplicate-versions'],
    )

    // Validation & abort error paths
    await assert.rejects(() => generateSbom(''), SbomGenerationError)
    await assert.rejects(
      () => generateSbom('.', { format: 'xml' as unknown as 'spdx' }),
      SbomGenerationError,
    )
    await assert.rejects(
      () => generateSbom('.', { specVersion: '1.4' as unknown as '1.6' }),
      SbomGenerationError,
    )
    const ac = new AbortController()
    ac.abort()
    await assert.rejects(
      () => generateSbom('.', { signal: ac.signal }),
      SbomGenerationError,
    )

    const emptyDir = makeFixtureRepo({ 'README.md': '# Empty\n' })
    try {
      await assert.rejects(() => generateSbom(emptyDir), SbomGenerationError)
      await assert.rejects(
        () => generateSbom(emptyDir, { scope: 'workspace' }),
        SbomGenerationError,
      )
      await assert.rejects(
        () => generateSbom(path.join(emptyDir, 'missing')),
        SbomGenerationError,
      )
    } finally {
      rmSync(emptyDir, { recursive: true, force: true })
    }

    // CLI + --output + --check-anomalies + --help + --describe + corrupt lock warning
    const cliDir = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: 'cli-test',
        version: '1.0.0',
        workspaces: { packages: ['pkgs/*'] },
      }),
      'pkgs/a/package.json': JSON.stringify({
        name: 'pkg-a',
        version: '1.0.0',
        dependencies: { foo: '1.0.0', unpinned: 'workspace:*' },
      }),
      'bun.lock': '{corrupt-json',
    })
    try {
      assert.equal(await runBomCli(['--help']), 0)
      assert.equal(await runBomCli(['--describe']), 0)
      const outPath = path.join(cliDir, 'out.cdx.json')
      assert.equal(
        await runBomCli([cliDir, '--deterministic', '--output', outPath]),
        0,
      )
      const written = JSON.parse(readFileSync(outPath, 'utf8')) as {
        bomFormat: string
      }
      assert.equal(written.bomFormat, 'CycloneDX')
      assert.equal(
        await runBomCli([cliDir, '--check-anomalies', '--output', outPath]),
        1,
      )
      assert.equal(await runBomCli([path.join(cliDir, 'missing')]), 1)
      const agg = aggregateSboms([
        (await generateSbom(cliDir, { deterministic: true })).document,
      ])
      assert.equal(agg.bomFormat, 'CycloneDX')

      // CLI inline option values, stdout output, --cache-ttl-days validation, and --no-cache
      let stdoutOutput = ''
      const origWrite = process.stdout.write.bind(process.stdout)
      process.stdout.write = ((chunk: string | Uint8Array): boolean => {
        stdoutOutput +=
          typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
        return true
      }) as typeof process.stdout.write
      try {
        assert.equal(
          await runBomCli([
            '--format=cyclonedx',
            '--spec-version',
            '1.5',
            '--scope',
            'project',
            '--no-dev',
            '--deterministic',
            cliDir,
          ]),
          0,
        )
        assert.equal(JSON.parse(stdoutOutput).specVersion, '1.5')
      } finally {
        process.stdout.write = origWrite
      }
      assert.equal(
        await runBomCli([cliDir, '--cache-ttl-days=0', '--output', outPath]),
        1,
      )
      assert.equal(
        await runBomCli([cliDir, '--cache-ttl-days', 'abc', '--output', outPath]),
        1,
      )
      assert.equal(
        await runBomCli([
          cliDir,
          '--cache-ttl-days',
          '3',
          '--no-cache',
          '--output',
          outPath,
        ]),
        0,
      )
      const origFetch = globalThis.fetch
      globalThis.fetch = (async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ responses: [] }),
        }) as unknown as Response) as typeof globalThis.fetch
      try {
        assert.equal(
          await runBomCli([
            cliDir,
            '--enrich',
            '--no-cache',
            '--cache-ttl-days',
            '3',
            '--output',
            outPath,
          ]),
          0,
        )
      } finally {
        globalThis.fetch = origFetch
      }
    } finally {
      rmSync(cliDir, { recursive: true, force: true })
    }
  })

  it('covers parser edge cases, workspace variants, SPDX dedup, and corrupt native inputs', async () => {
    // package-lock.json without packages object + edge-case integrity/keys
    const emptyLockDir = makeFixtureRepo({
      'package.json': JSON.stringify({ name: 'empty-lock', version: '1.0.0' }),
      'package-lock.json': JSON.stringify({ lockfileVersion: 3 }),
    })
    try {
      const res = await generateSbom(emptyLockDir)
      assert.equal(res.summary.components, 0)
    } finally {
      rmSync(emptyLockDir, { recursive: true, force: true })
    }

    const edgeJsDir = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: 'edge-js',
        version: '1.0.0',
        workspaces: ['exact-pkg', '!ignored/*', 'missing/*'],
      }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { dependencies: { good: '1.0.0' } },
          'custom-non-nm': { version: '1.0.0' },
          'node_modules/missing-ver': {},
          'node_modules/good': {
            version: '1.0.0',
            integrity: 'notahash',
          },
          'node_modules/empty-digest': {
            version: '1.0.0',
            integrity: 'sha512-',
          },
          'node_modules/unknown-alg': {
            version: '1.0.0',
            integrity: 'md5-AQID',
          },
        },
      }),
      'exact-pkg/package.json': JSON.stringify({
        name: 'exact-pkg',
        version: '1.0.0',
        dependencies: { valid: '^1.0.0', badType: 123 },
        devDependencies: { devonly: '2.0.0' },
      }),
    })
    try {
      const ws = detectWorkspaces(edgeJsDir)
      assert.equal(ws.isWorkspace, true)
      assert.equal(ws.members.length, 1)
      const res = await generateSbom(edgeJsDir, { includeDev: false })
      assert.ok(res.document.components.some(c => c.name === 'good'))
      assert.ok(res.document.components.some(c => c.name === 'valid'))
      assert.ok(!res.document.components.some(c => c.name === 'devonly'))
    } finally {
      rmSync(edgeJsDir, { recursive: true, force: true })
    }

    // pnpm-lock with optional, peer suffix, link:, and --no-dev + bun.lock invalid tuples
    const pnpmEdgeDir = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: 'pnpm-edge',
        version: '1.0.0',
        dependencies: { alpha: '1.0.0' },
      }),
      'pnpm-lock.yaml': [
        'lockfileVersion: "9.0"',
        'packages:',
        "  'link:../local':",
        '    resolution: {}',
        "  'alpha@1.0.0(react@18.2.0)':",
        '    optional: true',
        '  devpkg@1.0.0:',
        '    dev: true',
      ].join('\n'),
      'bun.lock': JSON.stringify({
        packages: {
          badTuple: 'not-an-array',
          noVer: ['noversion'],
          ok: ['beta@2.0.0', '', {}, 'sha256-AQID'],
        },
      }),
    })
    try {
      const res = await generateSbom(pnpmEdgeDir, { includeDev: false })
      assert.ok(res.document.components.some(c => c.name === 'alpha'))
      assert.ok(!res.document.components.some(c => c.name === 'devpkg'))
      assert.ok(res.document.components.some(c => c.name === 'beta'))
    } finally {
      rmSync(pnpmEdgeDir, { recursive: true, force: true })
    }

    // Native edge cases: comments/missing version in Cargo.lock, blank lines in go.mod,
    // composer non-slash package, corrupt native lockfile diagnostic, invalid package.json workspaces
    const nativeEdgeDir = makeFixtureRepo({
      'package.json': '{invalid-json',
      'Cargo.toml': '[package]\nname = "no-ws"\n',
      'Cargo.lock': [
        '# leading comment before any package',
        '[[package]]',
        'name = "no-version"',
        '[[package]]',
        'name = "demo"',
        'version = "1.0.0"',
      ].join('\n'),
      'go.mod': '\n// comment\nmodule example.com/app\n\nrequire (\n\n  example.com/lib v1.2.3\n)\n',
      'composer.lock': JSON.stringify({
        packages: [{ name: 'php', version: '8.3' }, { name: 'acme/pkg', version: '1.0.0' }],
      }),
      'packages.lock.json': '{corrupt-nuget',
    })
    try {
      const ws = detectWorkspaces(nativeEdgeDir)
      assert.equal(ws.isWorkspace, false)
      const res = await generateSbom(nativeEdgeDir)
      assert.ok(res.diagnostics.some(d => d.code === 'PARSER_FAILED'))
      assert.ok(res.document.components.some(c => c.purl === 'pkg:cargo/demo@1.0.0'))
      assert.ok(res.document.components.some(c => c.purl === 'pkg:composer/acme/pkg@1.0.0'))

      // SPDX when rootComponent duplicates a component and dependency has unknown ref
      const spdxRes = await generateSbom(nativeEdgeDir, {
        format: 'spdx',
        ecosystems: ['go'],
      })
      assert.equal(spdxRes.format, 'spdx')
    } finally {
      rmSync(nativeEdgeDir, { recursive: true, force: true })
    }

    // Direct toSpdxDocument edge cases (duplicate component ref & dangling dependency ref)
    const dupDir = makeFixtureRepo({
      'package.json': JSON.stringify({
        name: 'dup-app',
        version: '1.0.0',
        dependencies: { 'dup-app': '1.0.0' },
      }),
    })
    try {
      const cdx = await generateSbom(dupDir, { deterministic: true })
      const { toSpdxDocument } = await import('../../../packages/bom/src/formats.mts')
      const spdx = toSpdxDocument({
        ...cdx.document,
        dependencies: [
          ...cdx.document.dependencies,
          { ref: 'pkg:npm/unknown@0.0.0', dependsOn: ['pkg:npm/dup-app@1.0.0'] },
        ],
      })
      assert.equal(spdx.packages.length, 1)
    } finally {
      rmSync(dupDir, { recursive: true, force: true })
    }
  })
})
