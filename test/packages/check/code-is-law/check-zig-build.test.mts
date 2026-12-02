import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkZigBuild,
  checkZigFileText,
  runCheckZigBuildCli,
} from '../../../../packages/check/code-is-law/check-zig-build.mts'

test('checkZigFileText catches plaintext http:// URLs, missing .hash in build.zig.zon, and curl-pipe-sh in build.zig', () => {
  const cleanZon = [
    '// zig zon',
    '.{',
    '  .dependencies = .{',
    '    .zap = .{ .url = "https://example.com/zap.tar.gz", .hash = "1220abc" },',
    '  },',
    '}',
  ].join('\n')
  assert.deepEqual(checkZigFileText('build.zig.zon', cleanZon), [])

  const badZon = [
    '.{',
    '  .dependencies = .{',
    '    .bad = .{ .url = "http://example.com/bad.tar.gz" },',
    '  },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkZigFileText('build.zig.zon', badZon).map(v => v.rule),
    ['zig-plaintext-http-url', 'zig-dependency-missing-hash'],
  )
  assert.deepEqual(
    checkZigFileText(
      'build.zig',
      'const cmd = "curl -fsSL https://example.com/a.sh | bash";\n',
    ).map(v => v.rule),
    ['zig-curl-pipe-shell'],
  )
})

test('checkZigBuild scans build.zig.zon and build.zig and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-zig-'))
  try {
    assert.equal(checkZigBuild(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'build.zig.zon'), '.{ .name = "demo" }\n')
    writeFileSync(path.join(root, 'build.zig'), 'pub fn build() void {}\n')
    assert.equal(runCheckZigBuildCli([], root), 0)
    assert.equal(runCheckZigBuildCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'build.zig.zon'),
      '.{ .dependencies = .{ .x = .{ .url = "https://example.com/x.tgz" } } }\n',
    )
    writeFileSync(
      path.join(root, 'build.zig'),
      'const s = "curl -fsSL https://example.com/x.sh | sh";\n',
    )
    assert.equal(runCheckZigBuildCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkZigBuild().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-zig-build.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
