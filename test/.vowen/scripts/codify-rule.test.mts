import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const AI_DIR_URL = new URL('../../../.vowen/scripts/ai/', import.meta.url)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (specifier.startsWith('ai/') && specifier.endsWith('.mjs')) {
      const target = `${specifier.slice('ai/'.length, -'.mjs'.length)}.mts`
      return {
        shortCircuit: true,
        url: new URL(target, AI_DIR_URL).href,
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const {
  MAX_AGENTS_MD_BYTES,
  buildDeterministicBullet,
  buildPrompt,
  checkAgentsMdCaps,
  codifyRungs,
  frontmatterValue,
  main,
  parseArgs,
  renderDetailDoc,
  stripFrontmatter,
  tryDeterministicCodify,
} = await import('../../../.vowen/scripts/codify-rule.mts')
const { FLOOR_EFFORT, FLOOR_MODEL } =
  await import('../../../.vowen/scripts/lib/known-models.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/codify-rule.mts', import.meta.url),
)

test('frontmatterValue extracts keys from YAML frontmatter and ignores plain text', () => {
  assert.equal(frontmatterValue('no frontmatter here', 'name'), undefined)
  const memory = `---
name: feedback_keep_tests_isolated
type: feedback
metadata:
  topic: custom-value
---
Always use temp dirs.
`
  assert.equal(frontmatterValue(memory, 'name'), 'feedback_keep_tests_isolated')
  assert.equal(frontmatterValue(memory, 'type'), 'feedback')
  assert.equal(frontmatterValue(memory, 'topic'), 'custom-value')
  assert.equal(frontmatterValue(memory, 'missing'), undefined)
})

test('parseArgs validates flags, infers section and topic, and aborts on invalid inputs', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codify-args-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  const feedbackMem = path.join(tmpdir, 'feedback.md')
  writeFileSync(
    feedbackMem,
    `---
name: feedback_no_network_tests
type: feedback
---
Never hit real endpoints in unit tests.
`,
  )
  const referenceMem = path.join(tmpdir, 'reference.md')
  writeFileSync(
    referenceMem,
    `---
name: project_repo_layout
type: reference
---
Repo-specific layout details.
`,
  )
  const emptyMem = path.join(tmpdir, 'empty.md')
  writeFileSync(emptyMem, '   \n\t ')
  const namelessMem = path.join(tmpdir, 'nameless.md')
  writeFileSync(namelessMem, 'Just body without frontmatter.\n')

  assert.deepEqual(parseArgs(['--unknown', '--memory', feedbackMem]), {
    apply: false,
    memory:
      '---\nname: feedback_no_network_tests\ntype: feedback\n---\nNever hit real endpoints in unit tests.\n',
    memoryPath: feedbackMem,
    section: 'vowen',
    topic: 'no-network-tests',
  })

  const refParsed = parseArgs(['--memory', referenceMem, '--apply'])
  assert.equal(refParsed.apply, true)
  assert.equal(refParsed.section, 'repo')
  assert.equal(refParsed.topic, 'repo-layout')

  const overridden = parseArgs([
    '--memory',
    feedbackMem,
    '--section',
    'repo',
    '--topic',
    'custom-topic',
  ])
  assert.equal(overridden.section, 'repo')
  assert.equal(overridden.topic, 'custom-topic')

  assert.throws(() => parseArgs([]), { name: 'ScriptExit' })
  assert.throws(
    () => parseArgs(['--memory', path.join(tmpdir, 'missing.md')]),
    { name: 'ScriptExit' },
  )
  assert.throws(() => parseArgs(['--memory', emptyMem]), { name: 'ScriptExit' })
  assert.throws(
    () => parseArgs(['--memory', feedbackMem, '--section', 'invalid']),
    { name: 'ScriptExit' },
  )
  assert.throws(() => parseArgs(['--memory', namelessMem]), {
    name: 'ScriptExit',
  })
  assert.throws(
    () => parseArgs(['--memory', feedbackMem, '--topic', 'Bad_Topic']),
    { name: 'ScriptExit' },
  )
})

test('buildPrompt targets vowen vs repo surfaces based on section', () => {
  const vowenPrompt = buildPrompt({
    apply: false,
    memory: '  Rule body  \n',
    memoryPath: '/tmp/mem.md',
    section: 'vowen',
    topic: 'test-rule',
  })
  assert.match(vowenPrompt, /packages\/ai\/catalog\/guidance\/AGENTS\.md/)
  assert.match(vowenPrompt, /Vowen Standards/)
  assert.match(vowenPrompt, /docs\/vowen\/agents\.md\/test-rule\.md/)
  assert.match(vowenPrompt, /Rule body/)

  const repoPrompt = buildPrompt({
    apply: true,
    memory: 'Repo rule',
    memoryPath: '/tmp/repo.md',
    section: 'repo',
    topic: 'repo-rule',
  })
  assert.match(repoPrompt, /1\. In AGENTS\.md,/)
  assert.match(repoPrompt, /repo-owned postamble/)
  assert.match(repoPrompt, /docs\/repo\/agents\.md\/repo-rule\.md/)
})

test('codify-rule CLI handles --help, dry-run, missing claude, agent failure, and --apply success', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codify-cli-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  const memFile = path.join(tmpdir, 'rule.md')
  writeFileSync(
    memFile,
    `---
name: feedback_isolated_tests
type: feedback
---
Keep every unit test isolated in os.tmpdir().
`,
  )

  const discoverMock = path.join(tmpdir, 'discover-mock.mjs')
  const spawnMock = path.join(tmpdir, 'spawn-mock.mjs')
  const outputMock = path.join(tmpdir, 'output-mock.mjs')
  const preload = path.join(tmpdir, 'preload.mjs')

  writeFileSync(
    discoverMock,
    `import process from 'node:process'
export async function discoverAiAgents() {
  return process.env.TEST_HAS_CLAUDE === '1' ? { claude: '/mock/claude' } : {}
}
`,
  )
  writeFileSync(
    spawnMock,
    `import { writeFileSync } from 'node:fs'
import process from 'node:process'
export async function spawnAiAgent(opts) {
  if (process.env.TEST_SPAWN_RECORD) {
    writeFileSync(process.env.TEST_SPAWN_RECORD, JSON.stringify(opts))
  }
  if (process.env.TEST_AGENT_FAIL === '1') {
    return { exitCode: 2, stderr: 'agent failed' }
  }
  return { exitCode: 0, stderr: '' }
}
`,
  )
  writeFileSync(
    outputMock,
    `import process from 'node:process'
export function getScriptArgs() {
  return process.argv.slice(2).filter(arg => arg !== '--json')
}
export function getScriptLogger() {
  return {
    info: msg => process.stdout.write(msg + '\\n'),
    log: msg => process.stdout.write(msg + '\\n'),
    warn: msg => process.stderr.write(msg + '\\n'),
    error: msg => process.stderr.write(msg + '\\n'),
    fail: msg => process.stderr.write(msg + '\\n'),
    success: msg => process.stdout.write(msg + '\\n'),
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const profilesUrl = ${JSON.stringify(new URL('profiles.mts', AI_DIR_URL).href)}
const discoverUrl = ${JSON.stringify(pathToFileURL(discoverMock).href)}
const spawnUrl = ${JSON.stringify(pathToFileURL(spawnMock).href)}
const outputUrl = ${JSON.stringify(pathToFileURL(outputMock).href)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (specifier === 'ai/profiles.mjs') {
      return { shortCircuit: true, url: profilesUrl }
    }
    if (specifier === 'ai/discover.mjs') {
      return { shortCircuit: true, url: discoverUrl }
    }
    if (specifier === 'ai/spawn.mjs') {
      return { shortCircuit: true, url: spawnUrl }
    }
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/codify-rule.mts') &&
      specifier === './process/script-output.mts'
    ) {
      return { shortCircuit: true, url: outputUrl }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const helpResult = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/codify-rule\.mts/,
  )

  const dryRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--memory', memFile],
    { encoding: 'utf8' },
  )
  assert.equal(dryRun.status, 0, dryRun.stderr)
  assert.match(dryRun.stdout, /codify-rule: section=vowen topic=isolated-tests/)
  assert.match(dryRun.stdout, /DRY RUN/)
  assert.match(dryRun.stdout, /Keep every unit test isolated/)

  const noClaude = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--memory', memFile, '--apply'],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_HAS_CLAUDE: '0' },
    },
  )
  assert.equal(noClaude.status, 1)
  assert.match(noClaude.stderr, /claude CLI not on PATH/)

  const agentFail = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--memory', memFile, '--apply'],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_HAS_CLAUDE: '1', TEST_AGENT_FAIL: '1' },
    },
  )
  assert.equal(agentFail.status, 1)
  assert.match(agentFail.stderr, /codify agent exited 2: agent failed/)

  const spawnRecord = path.join(tmpdir, 'spawn-opts.json')
  const applyOk = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      SCRIPT_PATH,
      '--memory',
      memFile,
      '--section',
      'repo',
      '--apply',
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        TEST_HAS_CLAUDE: '1',
        TEST_SPAWN_RECORD: spawnRecord,
      },
    },
  )
  assert.equal(applyOk.status, 0, applyOk.stderr)
  assert.match(
    applyOk.stdout,
    /Codified isolated-tests: bullet in AGENTS\.md \+ detail in docs\/repo\/agents\.md\/isolated-tests\.md/,
  )
  const recorded = JSON.parse(readFileSync(spawnRecord, 'utf8')) as {
    effort: string
    model: string
  }
  assert.equal(recorded.model, FLOOR_MODEL)
  assert.equal(recorded.effort, FLOOR_EFFORT)
})

test('codify-rule deterministic-first helpers enforce 40KB/8-line caps and resolve without LLM when possible', async t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-codify-det-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  assert.equal(
    stripFrontmatter('---\nname: a\n---\nLine one\nLine two\n'),
    'Line one\nLine two',
  )
  assert.equal(stripFrontmatter('Plain body'), 'Plain body')

  assert.equal(checkAgentsMdCaps('# Ok\n\n### Sec\n- 1\n- 2\n').ok, true)
  const oversizedBytes = checkAgentsMdCaps('x'.repeat(MAX_AGENTS_MD_BYTES + 1))
  assert.equal(oversizedBytes.ok, false)
  assert.ok(oversizedBytes.bytes > MAX_AGENTS_MD_BYTES)

  const oversizedSection = checkAgentsMdCaps(
    [
      '# Title',
      '### Dense',
      ...Array.from({ length: 9 }, (_, i) => `- ${i}`),
    ].join('\n'),
  )
  assert.equal(oversizedSection.ok, false)
  assert.equal(oversizedSection.oversizedSections.length, 1)
  assert.equal(oversizedSection.oversizedSections[0]?.lines, 9)

  const richMem = [
    '---',
    'name: feedback_keep_floors_low',
    'description: Keep routine scripts on the floor tier',
    'type: feedback',
    '---',
    'Always start at deterministic code before calling an LLM.',
  ].join('\n')

  const vowenArgs = {
    apply: true,
    memory: richMem,
    memoryPath: path.join(tmpdir, 'mem.md'),
    section: 'vowen' as const,
    topic: 'keep-floors-low',
  }
  assert.equal(
    buildDeterministicBullet(vowenArgs),
    '- Keep routine scripts on the floor tier. [`keep-floors-low`](docs/vowen/agents.md/keep-floors-low.md)',
  )
  assert.equal(
    renderDetailDoc(vowenArgs),
    '# Keep Floors Low\n\nAlways start at deterministic code before calling an LLM.\n',
  )
  assert.equal(
    renderDetailDoc(
      vowenArgs,
      '# Keep Floors Low\n\nAlways start at deterministic code before calling an LLM.\n',
    ),
    '# Keep Floors Low\n\nAlways start at deterministic code before calling an LLM.\n',
  )

  // Missing AGENTS.md fails cleanly to LLM fallback.
  assert.equal(tryDeterministicCodify(vowenArgs, tmpdir).ok, false)

  // Create valid vowen AGENTS.md matching the real canonical marker layout
  // (`<!-- </vowen> -->` before `</details>`) -> bullet MUST land inside the marker.
  const guidanceDir = path.join(tmpdir, 'packages/ai/catalog/guidance')
  mkdirSync(guidanceDir, { recursive: true })
  writeFileSync(
    path.join(guidanceDir, 'AGENTS.md'),
    '# AGENTS.md\n\n<!-- <vowen> -->\n<details>\n- Existing rule.\n\n<!-- </vowen> -->\n\n</details>\n',
  )
  const vowenRes = tryDeterministicCodify(vowenArgs, tmpdir)
  assert.equal(vowenRes.ok, true)
  if (vowenRes.ok) {
    const bulletIdx = vowenRes.agentsContent.indexOf(
      'Keep routine scripts on the floor tier.',
    )
    const markerIdx = vowenRes.agentsContent.indexOf('<!-- </vowen> -->')
    assert.ok(bulletIdx > 0 && markerIdx > bulletIdx)
    assert.match(vowenRes.docContent, /^# Keep Floors Low/)
  }

  // CRLF frontmatter extracts cleanly too.
  assert.equal(
    frontmatterValue(
      '---\r\nname: feedback_crlf\r\ndescription: Works\r\n---\r\nBody',
      'description',
    ),
    'Works',
  )

  // Create valid repo AGENTS.md with ## 🏗️ section and <details> fold -> bullet lands inside fold.
  writeFileSync(
    path.join(tmpdir, 'AGENTS.md'),
    '# Repo\n\n## 🏗️ Repo-Specific\n\n<details>\n- Existing.\n\n</details>\n',
  )
  const repoRes = tryDeterministicCodify(
    { ...vowenArgs, section: 'repo' },
    tmpdir,
  )
  assert.equal(repoRes.ok, true)
  if (repoRes.ok) {
    const bulletIdx = repoRes.agentsContent.indexOf(
      'docs/repo/agents.md/keep-floors-low.md',
    )
    const detailsCloseIdx = repoRes.agentsContent.indexOf('</details>')
    assert.ok(bulletIdx > 0 && detailsCloseIdx > bulletIdx)
  }

  // Over-cap AGENTS.md falls back cleanly to LLM.
  writeFileSync(
    path.join(tmpdir, 'AGENTS.md'),
    `# Repo\n\n## 🏗️ Repo-Specific\n\n${'a'.repeat(MAX_AGENTS_MD_BYTES)}\n`,
  )
  const overCap = tryDeterministicCodify(
    { ...vowenArgs, section: 'repo' },
    tmpdir,
  )
  assert.equal(overCap.ok, false)

  // Oversized description, append to existing doc, duplicate bullet, </details>-only anchor, and missing anchors.
  assert.equal(
    buildDeterministicBullet({
      ...vowenArgs,
      memory: `---\nname: a\ndescription: ${'x'.repeat(200)}\n---\nBody\n`,
    }),
    undefined,
  )
  assert.equal(
    renderDetailDoc(vowenArgs, '# Keep Floors Low\n\nExisting note.\n'),
    '# Keep Floors Low\n\nExisting note.\n\nAlways start at deterministic code before calling an LLM.\n',
  )
  writeFileSync(
    path.join(guidanceDir, 'AGENTS.md'),
    '# AGENTS.md\n\n<details>\n- Existing.\n</details>\n',
  )
  assert.equal(tryDeterministicCodify(vowenArgs, tmpdir).ok, true)
  writeFileSync(
    path.join(guidanceDir, 'AGENTS.md'),
    '# AGENTS.md\n\n- Already linked (docs/vowen/agents.md/keep-floors-low.md)\n',
  )
  assert.equal(tryDeterministicCodify(vowenArgs, tmpdir).ok, true)
  writeFileSync(path.join(guidanceDir, 'AGENTS.md'), '# No markers at all\n')
  assert.equal(tryDeterministicCodify(vowenArgs, tmpdir).ok, false)
  writeFileSync(path.join(tmpdir, 'AGENTS.md'), '# No repo heading\n')
  assert.equal(
    tryDeterministicCodify({ ...vowenArgs, section: 'repo' }, tmpdir).ok,
    false,
  )

  // Exercise deterministic dry-run and --apply in-process via main(tmpdir).
  writeFileSync(
    path.join(guidanceDir, 'AGENTS.md'),
    '# AGENTS.md\n\n<!-- <vowen> -->\n<details>\n- Existing.\n\n<!-- </vowen> -->\n</details>\n',
  )
  const richMemPath = path.join(tmpdir, 'rich-mem.md')
  writeFileSync(richMemPath, richMem)
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })
  process.argv = ['node', SCRIPT_PATH, '--memory', richMemPath]
  await main(tmpdir)
  process.argv = ['node', SCRIPT_PATH, '--memory', richMemPath, '--apply']
  await main(tmpdir)
  assert.match(
    readFileSync(path.join(guidanceDir, 'AGENTS.md'), 'utf8'),
    /keep-floors-low/,
  )
  assert.match(
    readFileSync(
      path.join(tmpdir, 'docs/vowen/agents.md/keep-floors-low.md'),
      'utf8',
    ),
    /^# Keep Floors Low/,
  )

  // Latency-first single-rung selection: direct Claude Haiku when installed,
  // else single fastest fallback CLI on Claude-less machines.
  assert.deepEqual(
    codifyRungs({
      claude: '/bin/claude',
      codex: '/bin/codex',
      opencode: '/bin/opencode',
    }),
    [
      {
        agent: 'claude',
        effort: FLOOR_EFFORT,
        model: FLOOR_MODEL,
      },
    ],
  )
  assert.deepEqual(
    codifyRungs({ codex: '/bin/codex', opencode: '/bin/opencode' }),
    [{ agent: 'codex', effort: 'low', model: 'gpt-6-luna' }],
  )
  assert.deepEqual(codifyRungs({ opencode: '/bin/opencode' }), [
    {
      agent: 'opencode',
      effort: 'low',
      model: 'fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731',
    },
  ])
  assert.deepEqual(codifyRungs({}), [])
})
