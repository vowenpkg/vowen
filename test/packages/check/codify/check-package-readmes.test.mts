import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  checkPackageReadmeText,
  checkPackageReadmes,
  classifyPackageArchetype,
  runCheckPackageReadmesCli,
} from '../../../../packages/check/codify/check-package-readmes.mts'
import { measureReadability } from '../../../../packages/check/codify/readability.mts'

test('classifyPackageArchetype classifies all 6 package archetypes', () => {
  assert.equal(classifyPackageArchetype({ name: '@vowen/cli' }), 'cli')
  assert.equal(
    classifyPackageArchetype({
      name: '@vowen/guard-darwin-arm64',
      os: ['darwin'],
      cpu: ['arm64'],
    }),
    'native-leaf',
  )
  assert.equal(
    classifyPackageArchetype({ name: '@vowen/bun-security-scanner' }),
    'scanner',
  )
  assert.equal(
    classifyPackageArchetype({ name: '@vowen/core-security-scanner' }),
    'library',
  )
  assert.equal(
    classifyPackageArchetype({ name: '@vowen/claude-security-plugin' }),
    'plugin',
  )
  assert.equal(
    classifyPackageArchetype({
      name: '@vowen/fmt',
      exports: { '.': './dist/index.cjs', './presets': './dist/presets.cjs' },
    }),
    'preset',
  )
  assert.equal(
    classifyPackageArchetype({
      name: '@vowen/purl',
      exports: { '.': './dist/index.cjs' },
    }),
    'library',
  )
})

test('checkPackageReadmeText accepts clean 3rd-grade READMEs and flags anti-patterns', () => {
  const cleanPreset = [
    '# @vowen/fmt',
    '',
    'Format code and shrink image files in your repo.',
    '',
    '## Install',
    '',
    'Use the Vowen CLI. It adds this package as a pinned dev dependency.',
    '',
    '```sh',
    'npx vowen setup --presets fmt --apply',
    '```',
    '',
    '## Usage',
    '',
    '```sh',
    'pnpm run format',
    '```',
    '',
    '## License',
    '',
    'MIT',
    '',
  ].join('\n')

  assert.deepEqual(
    checkPackageReadmeText({
      pkg: {
        name: '@vowen/fmt',
        exports: {
          '.': './dist/index.cjs',
          './presets': './dist/presets.cjs',
          './package.json': './package.json',
        },
      },
      relPath: 'packages/fmt/README.md',
      markdown: cleanPreset,
    }),
    [],
  )

  const bad = checkPackageReadmeText({
    pkg: {
      name: '@vowen/demo',
      exports: { '.': './dist/index.cjs', './presets': './dist/presets.cjs' },
    },
    relPath: 'packages/demo/README.md',
    mode: 'packed',
    markdown: [
      '# Wrong Name',
      '',
      'Simply use this tool — e.g. for things (with a very long parenthetical aside here).',
      'Read [here](docs/guide.md) or https://raw.githubusercontent.com/vowenpkg/vowen/HEAD/assets/a.svg',
      '',
      '```sh',
      'cargo test',
      '```',
      '',
      '```sh',
      'cargo test',
      '```',
    ].join('\n'),
  })

  const rules = new Set(bad.map(v => v.rule))
  for (const expected of [
    'readme-h1-mismatch',
    'readme-missing-install',
    'readme-missing-archetype-section',
    'readme-missing-license',
    'readme-contributor-command',
    'readme-em-dash',
    'readme-long-parenthetical',
    'readme-style-violation',
    'readme-relative-link',
    'readme-unpinned-head-ref',
    'readme-duplicate-code-block',
    'readme-gate-missing-cli-flow',
  ] as const) {
    assert.ok(rules.has(expected), `expected rule ${expected}`)
  }
})

test('checkPackageReadmes and CLI handle clean and failing temp repos', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-readmes-'))
  try {
    mkdirSync(path.join(tmp, 'packages', 'fmt'), { recursive: true })
    writeFileSync(
      path.join(tmp, 'packages', 'fmt', 'package.json'),
      JSON.stringify({ name: '@vowen/fmt', version: '0.1.0' }),
    )
    writeFileSync(
      path.join(tmp, 'packages', 'fmt', 'README.md'),
      '# @vowen/fmt\n\nFormat files.\n\n## Install\n\n```sh\npnpm add -D @vowen/fmt\n```\n\n## Usage\n\n```ts\nimport "@vowen/fmt"\n```\n\n## License\n\nMIT\n',
    )

    const okSummary = checkPackageReadmes({ rootDir: tmp })
    assert.equal(okSummary.ok, true)
    assert.equal(okSummary.checkedFiles, 1)
    assert.equal(runCheckPackageReadmesCli(['--json'], { rootDir: tmp }), 0)

    writeFileSync(
      path.join(tmp, 'packages', 'fmt', 'README.md'),
      '# Wrong\n\nNo sections.\n',
    )
    assert.equal(runCheckPackageReadmesCli([], { rootDir: tmp }), 1)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-package-readmes.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})

test('checkPackageReadmeText requires host wiring for plugins and scanners', () => {
  const missingHost = checkPackageReadmeText({
    pkg: { name: '@vowen/opencode-security-plugin' },
    relPath: 'packages/opencode-security-plugin/README.md',
    markdown: [
      '# @vowen/opencode-security-plugin',
      '',
      'OpenCode security plugin.',
      '',
      '## Install',
      '',
      '```sh',
      'pnpm add @vowen/opencode-security-plugin',
      '```',
      '',
      '## Usage',
      '',
      '```js',
      "export { VowenSecurityPlugin } from '@vowen/opencode-security-plugin'",
      '```',
      '',
      '## License',
      '',
      'MIT',
      '',
    ].join('\n'),
  })
  assert.ok(
    missingHost.some(v => v.rule === 'readme-plugin-missing-host-wiring'),
  )
})

test('checkPackageReadmeText enforces Vowen CLI pinned dev-dep flow for gate packages', () => {
  const pkg = {
    name: '@vowen/check',
    exports: { '.': './dist/index.cjs', './presets': './dist/presets.cjs' },
  }
  const missingCli = checkPackageReadmeText({
    pkg,
    relPath: 'packages/check/README.md',
    markdown: [
      '# @vowen/check',
      '',
      'Run repo checks.',
      '',
      '## Install',
      '',
      'Add as a pinned dev dependency.',
      '',
      '```sh',
      'pnpm add -D @vowen/check',
      '```',
      '',
      '## Usage',
      '',
      '```sh',
      'pnpm run check',
      '```',
      '',
      '## License',
      '',
      'MIT',
      '',
    ].join('\n'),
  })
  assert.ok(missingCli.some(v => v.rule === 'readme-gate-missing-cli-flow'))

  const missingPinned = checkPackageReadmeText({
    pkg,
    relPath: 'packages/check/README.md',
    markdown: [
      '# @vowen/check',
      '',
      'Run repo checks.',
      '',
      '## Install',
      '',
      'Use the Vowen CLI.',
      '',
      '```sh',
      'npx vowen setup --presets check --apply',
      '```',
      '',
      '## Usage',
      '',
      '```sh',
      'pnpm run check',
      '```',
      '',
      '## License',
      '',
      'MIT',
      '',
    ].join('\n'),
  })
  assert.ok(missingPinned.some(v => v.rule === 'readme-gate-missing-cli-flow'))

  const validMultiPreset = checkPackageReadmeText({
    pkg,
    relPath: 'packages/check/README.md',
    markdown: [
      '# @vowen/check',
      '',
      'Run repo checks.',
      '',
      '## Install',
      '',
      'Use the Vowen CLI. It adds this package as a pinned dev dependency.',
      '',
      '```sh',
      'npx vowen setup --presets fmt,check --apply',
      '```',
      '',
      '## Usage',
      '',
      '```sh',
      'pnpm run check',
      '```',
      '',
      '## License',
      '',
      'MIT',
      '',
    ].join('\n'),
  })
  assert.deepEqual(validMultiPreset, [])

  const hyphenatedFalsePositive = checkPackageReadmeText({
    pkg,
    relPath: 'packages/check/README.md',
    markdown: [
      '# @vowen/check',
      '',
      'Run repo checks.',
      '',
      '## Install',
      '',
      'Use the Vowen CLI. It adds this package as a pinned dev dependency.',
      '',
      '```sh',
      'npx vowen setup --presets check-other --apply',
      '```',
      '',
      '## Usage',
      '',
      '```sh',
      'pnpm run check',
      '```',
      '',
      '## License',
      '',
      'MIT',
      '',
    ].join('\n'),
  })
  assert.ok(
    hyphenatedFalsePositive.some(
      v => v.rule === 'readme-gate-missing-cli-flow',
    ),
  )

  for (const cmd of [
    'npx vowen setup --presets=check --apply',
    'npx vowen setup --apply --presets check',
  ]) {
    const validVariant = checkPackageReadmeText({
      pkg,
      relPath: 'packages/check/README.md',
      markdown: [
        '# @vowen/check',
        '',
        'Run repo checks.',
        '',
        '## Install',
        '',
        'Use the Vowen CLI. It adds this package as a pinned dev dependency.',
        '',
        '```sh',
        cmd,
        '```',
        '',
        '## Usage',
        '',
        '```sh',
        'pnpm run check',
        '```',
        '',
        '## License',
        '',
        'MIT',
        '',
      ].join('\n'),
    })
    assert.deepEqual(validVariant, [], `Expected valid CLI command: ${cmd}`)
  }
})

test('measureReadability handles empty prose, fences, tables, and multi-syllable words', () => {
  assert.deepEqual(
    measureReadability(
      [
        '# Heading',
        '',
        '```sh',
        'echo ignored prose inside code fence',
        '```',
        '',
        '| a | b |',
        '---',
        '<!-- comment -->',
        '<details><summary>ignored</summary></details>',
        'One two.',
      ].join('\n'),
    ),
    {
      words: 0,
      sentences: 0,
      syllables: 0,
      gradeLevel: 0,
      longestSentenceWords: 0,
    },
  )

  const metrics = measureReadability(
    [
      '- Run the fast tool in your repo.',
      '> Rhythm myths stay calm and brief.',
    ].join('\n'),
  )
  assert.equal(metrics.sentences, 2)
  assert.ok(metrics.words >= 12)
  assert.ok(metrics.syllables >= metrics.words)
  assert.ok(metrics.longestSentenceWords >= 6)
})

test('checkPackageReadmeText covers missing/multiple H1, word budget, native-leaf, exports, readability, and root CLI', () => {
  const noH1 = checkPackageReadmeText({
    pkg: { name: '@vowen/lib' },
    relPath: 'packages/lib/README.md',
    markdown: 'No title.\n\n## Install\n\n## Usage\n\n## License\n\nMIT\n',
  })
  assert.ok(noH1.some(v => v.rule === 'readme-missing-h1'))

  const multiH1AndExports = checkPackageReadmeText({
    pkg: {
      name: '@vowen/lib',
      exports: {
        '.': './dist/index.cjs',
        './sub': './dist/sub.cjs',
        './package.json': './package.json',
      },
    },
    relPath: 'packages/lib/README.md',
    markdown: [
      '# @vowen/lib',
      '',
      '# Extra heading',
      '',
      'Implementation sophistication necessitates extraordinary architectural rationalization across multifaceted multidisciplinary organizational methodologies and hyperdimensional computational infrastructure paradigms today.',
      'This single sentence intentionally contains far more than twenty two separate plain English words so that the sentence length readability guard reliably fires during automated testing.',
      '',
      '## Install',
      '',
      '```sh',
      '',
      '```',
      '',
      '## Usage',
      '',
      '## Exports',
      '',
      'Only root export.',
      '',
      '## License',
      '',
      'MIT',
      '',
      'word '.repeat(150),
    ].join('\n'),
  })
  const rules = new Set(multiH1AndExports.map(v => v.rule))
  assert.ok(rules.has('readme-multiple-h1'))
  assert.ok(rules.has('readme-word-budget'))
  assert.ok(rules.has('readme-undocumented-export'))
  assert.ok(rules.has('readme-readability'))

  const cleanLeaf = checkPackageReadmeText({
    pkg: {
      name: '@vowen/guard-linux-x64-gnu',
      os: ['linux'],
      cpu: ['x64'],
    },
    relPath: 'packages/guard-linux-x64-gnu/README.md',
    markdown: '# @vowen/guard-linux-x64-gnu\n\nNative binary.\n',
  })
  assert.deepEqual(cleanLeaf, [])

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-pkg-readmes-root-'))
  try {
    writeFileSync(
      path.join(tmp, 'package.json'),
      JSON.stringify({ name: '@vowen/cli', version: '0.1.0' }),
    )
    writeFileSync(
      path.join(tmp, 'README.md'),
      '# @vowen/cli\n\nRun Vowen.\n\n## Install\n\n```sh\npnpm add @vowen/cli\n```\n\n## Usage\n\n```sh\nnpx vowen guide\n```\n\n## License\n\nMIT\n',
    )
    assert.equal(
      runCheckPackageReadmesCli(['--include-root'], { rootDir: tmp }),
      0,
    )
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
