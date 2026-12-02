import assert from 'node:assert/strict'
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)

test('standalone distribution uses the first-party Socket API client', async () => {
  const distribution = JSON.parse(
    readFileSync(path.join(root, 'dist/distribution.json'), 'utf8'),
  ) as { dependencies?: Record<string, string> }
  const rootPkg = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as {
    dependencies: Record<string, string>
    devDependencies: Record<string, string>
  }
  assert.equal(distribution.dependencies?.['@socketsecurity/sdk'], undefined)
  assert.equal(
    distribution.dependencies?.['@modelcontextprotocol/client'],
    rootPkg.devDependencies['@modelcontextprotocol/client'],
  )
  assert.equal(
    distribution.dependencies?.['@modelcontextprotocol/server'],
    rootPkg.dependencies['@modelcontextprotocol/server'],
  )

  const isolatedRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-dist-test-'))
  try {
    cpSync(path.join(root, 'dist'), isolatedRoot, { recursive: true })
    writeFileSync(
      path.join(isolatedRoot, 'package.json'),
      '{"name":"vowen-distribution-test","type":"module"}\n',
    )

    const emittedModules: string[] = []
    const visit = (directory: string): void => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name)
        if (entry.isDirectory()) {
          visit(file)
        } else if (entry.name.endsWith('.cjs')) {
          emittedModules.push(file)
        }
      }
    }
    visit(isolatedRoot)
    for (const file of emittedModules) {
      assert.doesNotMatch(
        readFileSync(file, 'utf8'),
        /(?:from\s*|import\s*\(|require\s*\()['"]@socketsecurity\/sdk['"]/,
        `${path.relative(isolatedRoot, file)} must not load the SDK externally`,
      )
      assert.doesNotMatch(
        readFileSync(file, 'utf8'),
        /(?:from\s*|import\s*\(|require\s*\()['"]@modelcontextprotocol\/(?:client|server)['"]/,
        `${path.relative(isolatedRoot, file)} must not load the MCP SDK externally`,
      )
    }

    const isolatedEntry = path.join(
      isolatedRoot,
      'scripts/registry/npm/scan/run.cjs',
    )
    const scanner = await import(pathToFileURL(isolatedEntry).href)
    assert.equal(typeof scanner.preflightVowenScanAuth, 'function')

    const result = await scanner.preflightVowenScanAuth({
      env: { SOCKET_API_TOKEN: 'fixture-token', VOWEN_ORG_SLUG: 'fixture-org' },
      interactive: false,
      apiFactory: token => {
        assert.equal(token, 'fixture-token')
        return {
          getQuota: async () => ({ success: true }),
        }
      },
    })

    assert.equal(result?.orgSlug, 'fixture-org')
  } finally {
    rmSync(isolatedRoot, { recursive: true, force: true })
  }
})
