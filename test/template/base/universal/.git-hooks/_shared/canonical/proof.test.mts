import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import {
  canonicalMemberCopyMatches,
  canonicalRecipeCopyMatches,
  canonicalRecipeMatches,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/proof.mts'
import type { CanonicalIndexEntry } from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/proof.mts'
import { canonicalReceiptPath } from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/receipt.mts'

interface SigningEnv {
  keyPath: string
  allowedPath: string
}

function createSigningEnv(dir: string): SigningEnv {
  const keyPath = path.join(dir, 'signing_key')
  execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', keyPath])
  const pub = readFileSync(`${keyPath}.pub`, 'utf8').trim()
  const allowedPath = path.join(dir, 'allowed_signers')
  writeFileSync(allowedPath, `test@example.invalid ${pub}\n`)
  return { keyPath, allowedPath }
}

function initRepo(dir: string, origin: string, signing?: SigningEnv): void {
  mkdirSync(dir, { recursive: true })
  execFileSync('git', ['init', '-b', 'main', dir])
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'])
  execFileSync('git', [
    '-C',
    dir,
    'config',
    'user.email',
    'test@example.invalid',
  ])
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin])
  if (signing) {
    execFileSync('git', ['-C', dir, 'config', 'gpg.format', 'ssh'])
    execFileSync('git', [
      '-C',
      dir,
      'config',
      'user.signingkey',
      signing.keyPath,
    ])
    execFileSync('git', [
      '-C',
      dir,
      'config',
      'gpg.ssh.allowedSignersFile',
      signing.allowedPath,
    ])
    execFileSync('git', ['-C', dir, 'config', 'commit.gpgsign', 'true'])
  } else {
    execFileSync('git', ['-C', dir, 'config', 'commit.gpgsign', 'false'])
  }
}

function commitFiles(
  dir: string,
  files: Record<string, { content: string; executable?: boolean }>,
  message: string,
  signed = false,
): string {
  for (const [rel, spec] of Object.entries(files)) {
    const fullPath = path.join(dir, rel)
    mkdirSync(path.dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, spec.content)
    if (spec.executable) {
      chmodSync(fullPath, 0o755)
    }
    execFileSync('git', ['-C', dir, 'add', rel])
  }
  const args = signed
    ? ['-C', dir, 'commit', '-S', '-m', message]
    : ['-C', dir, 'commit', '--no-gpg-sign', '-m', message]
  execFileSync('git', args)
  return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim()
}

function entryFor(
  text: string,
  mode: '100644' | '100755' = '100644',
): CanonicalIndexEntry {
  return {
    mode,
    oid: 'a'.repeat(40),
    content: Buffer.from(text),
  }
}

function writeMemberConfig(member: string): string {
  return commitFiles(
    member,
    {
      '.config/repo/vowen.json': {
        content: JSON.stringify({
          repoName: 'vowen-cli',
          release: { github: false },
        }),
      },
    },
    'config',
  )
}

test('canonicalRecipeMatches verifies signed single-step, subset-hunk, executable, and unique-replacement recipes', t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-proof-recipe-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const signing = createSigningEnv(base)

  const producer = path.join(base, 'producer')
  initRepo(producer, 'https://github.com/example-org/vowen.git', signing)
  const member = path.join(base, 'member')
  initRepo(member, 'https://github.com/example-org/vowen-cli.git')

  const initialTemplate = [
    'line1',
    'line2',
    'line3',
    'line4',
    'line5',
    'line6',
    'line7',
    'line8',
    'line9',
    'line10',
    'line11',
    'line12',
    'line13',
    'line14',
    'line15',
    '',
  ].join('\n')
  const updatedTemplate = [
    'LINE1',
    'line2',
    'line3',
    'line4',
    'line5',
    'line6',
    'line7',
    'line8',
    'line9',
    'line10',
    'line11',
    'line12',
    'line13',
    'line14',
    'LINE15',
    '',
  ].join('\n')

  const rootCommit = commitFiles(
    producer,
    {
      'template/base/universal/AGENTS.md': { content: '# Vowen\n' },
      'template/base/universal/app.txt': { content: initialTemplate },
      'template/base/universal/run.sh': {
        content: '#!/bin/sh\necho one\n',
        executable: true,
      },
    },
    'root signed',
    true,
  )

  const twoHunkCommit = commitFiles(
    producer,
    {
      'template/base/universal/app.txt': { content: updatedTemplate },
      'template/base/universal/run.sh': {
        content: '#!/bin/sh\necho two\n',
        executable: true,
      },
    },
    'update app and run.sh',
    true,
  )

  const unsignedCommit = commitFiles(
    producer,
    {
      'template/base/universal/app.txt': {
        content: updatedTemplate.replace('LINE15', 'LINE15_UNSIGNED'),
      },
    },
    'unsigned change',
    false,
  )

  const modeChangeCommit = commitFiles(
    producer,
    {
      'template/base/universal/app.txt': {
        content: updatedTemplate.replace('LINE15', 'LINE15_MODE'),
        executable: true,
      },
    },
    'mode change',
    true,
  )

  execFileSync('git', ['-C', producer, 'checkout', '-b', 'side', rootCommit], {
    stdio: 'ignore',
  })
  const sideCommit = commitFiles(
    producer,
    {
      'template/base/universal/side.txt': { content: 'side\n' },
    },
    'side',
    true,
  )
  execFileSync('git', ['-C', producer, 'checkout', 'main'], {
    stdio: 'ignore',
  })
  const mergeCommit = execFileSync(
    'git',
    ['-C', producer, 'merge', '--no-ff', '-S', '-m', 'merge side', sideCommit],
    { encoding: 'utf8' },
  )
  assert.ok(mergeCommit)
  const mergeSha = execFileSync('git', ['-C', producer, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim()

  // Member baseline matches initial template plus extra line for unique-replacement fallback on hunk 1.
  writeMemberConfig(member)
  const memberBaseline = initialTemplate.replace('line12\n', 'custom12\n')
  const memberHead = commitFiles(
    member,
    {
      'app.txt': { content: memberBaseline },
      'run.sh': { content: '#!/bin/sh\necho one\n', executable: true },
    },
    'member baseline',
  )

  // 1. Subset hunk [0] strict match
  const hunk0Target = memberBaseline.replace('line1\n', 'LINE1\n')
  assert.equal(
    canonicalRecipeMatches(member, 'app.txt', entryFor(hunk0Target), {
      version: 1,
      memberHead,
      producerRoot: producer,
      patches: [
        {
          commit: twoHunkCommit,
          sourcePath: 'template/base/universal/app.txt',
          targetPath: 'app.txt',
          hunks: [0],
        },
      ],
    }),
    true,
  )

  // 2. Executable file strict match (chmod 0755)
  assert.equal(
    canonicalRecipeMatches(
      member,
      'run.sh',
      entryFor('#!/bin/sh\necho two\n', '100755'),
      {
        version: 1,
        memberHead,
        producerRoot: producer,
        patches: [
          {
            commit: twoHunkCommit,
            sourcePath: 'template/base/universal/run.sh',
            targetPath: 'run.sh',
          },
        ],
      },
    ),
    true,
  )

  // 3. Unique-replacement fallback when whole patch fails strict apply
  // (hunk 0 applies strictly via `continue`, hunk 1 uses `applyCanonicalReplacements`)
  const bothHunksTarget = memberBaseline
    .replace('line1\n', 'LINE1\n')
    .replace('line15\n', 'LINE15\n')
  assert.equal(
    canonicalRecipeMatches(member, 'app.txt', entryFor(bothHunksTarget), {
      version: 1,
      memberHead,
      producerRoot: producer,
      patches: [
        {
          commit: twoHunkCommit,
          sourcePath: 'template/base/universal/app.txt',
          targetPath: 'app.txt',
          application: 'unique-replacement',
        },
      ],
    }),
    true,
  )

  // 4. Rejects strict failure without unique-replacement
  assert.equal(
    canonicalRecipeMatches(member, 'app.txt', entryFor(bothHunksTarget), {
      version: 1,
      memberHead,
      producerRoot: producer,
      patches: [
        {
          commit: twoHunkCommit,
          sourcePath: 'template/base/universal/app.txt',
          targetPath: 'app.txt',
        },
      ],
    }),
    false,
  )

  // 5. Rejects unique-replacement when replacement itself cannot apply
  assert.equal(
    canonicalRecipeMatches(
      member,
      'app.txt',
      entryFor('wrong\n'),
      {
        version: 1,
        memberHead,
        producerRoot: producer,
        patches: [
          {
            commit: twoHunkCommit,
            sourcePath: 'template/base/universal/app.txt',
            targetPath: 'app.txt',
            application: 'unique-replacement',
          },
        ],
      },
      {
        readGit: (root, args, opts) => {
          // Force strict patch fail, and make baseline at member HEAD not contain 'line15'
          if (
            root === member &&
            args[0] === 'ls-tree' &&
            args[3] === 'app.txt'
          ) {
            return {
              status: 0,
              stdout: Buffer.from(`100644 blob ${'b'.repeat(40)}\tapp.txt\0`),
            }
          }
          if (root === member && args[0] === 'cat-file') {
            return { status: 0, stdout: Buffer.from('no match\n') }
          }
          return {
            status: 0,
            stdout: execFileSync(
              'git',
              ['--no-replace-objects', '--literal-pathspecs', ...args],
              { cwd: root, input: opts?.input },
            ),
          }
        },
      },
    ),
    false,
  )

  // 6. Invalid recipes / disallowed producer / wrong HEAD / missing or mode-mismatched baseline
  assert.equal(
    canonicalRecipeMatches(member, 'app.txt', entryFor(hunk0Target), null),
    false,
  )
  assert.equal(
    canonicalRecipeMatches(member, 'other.txt', entryFor(hunk0Target), {
      version: 1,
      memberHead,
      producerRoot: producer,
      patches: [
        {
          commit: twoHunkCommit,
          sourcePath: 'template/base/universal/app.txt',
          targetPath: 'app.txt',
        },
      ],
    }),
    false,
  )
  assert.equal(
    canonicalRecipeMatches(
      member,
      'app.txt',
      entryFor(hunk0Target),
      {
        version: 1,
        memberHead,
        producerRoot: producer,
        patches: [
          {
            commit: twoHunkCommit,
            sourcePath: 'template/base/universal/app.txt',
            targetPath: 'app.txt',
          },
        ],
      },
      { producerAllowed: () => false },
    ),
    false,
  )
  assert.equal(
    canonicalRecipeMatches(member, 'app.txt', entryFor(hunk0Target), {
      version: 1,
      memberHead: 'c'.repeat(40),
      producerRoot: producer,
      patches: [
        {
          commit: twoHunkCommit,
          sourcePath: 'template/base/universal/app.txt',
          targetPath: 'app.txt',
        },
      ],
    }),
    false,
  )
  assert.equal(
    canonicalRecipeMatches(member, 'app.txt', entryFor(hunk0Target, '100755'), {
      version: 1,
      memberHead,
      producerRoot: producer,
      patches: [
        {
          commit: twoHunkCommit,
          sourcePath: 'template/base/universal/app.txt',
          targetPath: 'app.txt',
        },
      ],
    }),
    false,
  )

  // 7. Duplicate commit, root commit, unsigned commit, mode change, merge commit, sourceAllowed false, throwing sourceAllowed
  for (const badSteps of [
    [
      {
        commit: twoHunkCommit,
        sourcePath: 'template/base/universal/app.txt',
        targetPath: 'app.txt',
        hunks: [0],
      },
      {
        commit: twoHunkCommit,
        sourcePath: 'template/base/universal/app.txt',
        targetPath: 'app.txt',
        hunks: [1],
      },
    ],
    [
      {
        commit: rootCommit,
        sourcePath: 'template/base/universal/app.txt',
        targetPath: 'app.txt',
      },
    ],
    [
      {
        commit: unsignedCommit,
        sourcePath: 'template/base/universal/app.txt',
        targetPath: 'app.txt',
      },
    ],
    [
      {
        commit: modeChangeCommit,
        sourcePath: 'template/base/universal/app.txt',
        targetPath: 'app.txt',
      },
    ],
    [
      {
        commit: mergeSha,
        sourcePath: 'template/base/universal/app.txt',
        targetPath: 'app.txt',
      },
    ],
    [
      {
        commit: twoHunkCommit,
        sourcePath: 'template/base/universal/run.sh',
        targetPath: 'app.txt',
      },
    ],
  ]) {
    assert.equal(
      canonicalRecipeMatches(member, 'app.txt', entryFor(hunk0Target), {
        version: 1,
        memberHead,
        producerRoot: producer,
        patches: badSteps,
      }),
      false,
    )
  }

  assert.equal(
    canonicalRecipeMatches(
      member,
      'app.txt',
      entryFor(hunk0Target),
      {
        version: 1,
        memberHead,
        producerRoot: producer,
        patches: [
          {
            commit: twoHunkCommit,
            sourcePath: 'template/base/universal/app.txt',
            targetPath: 'app.txt',
          },
        ],
      },
      {
        sourceAllowed: () => {
          throw new Error('boom')
        },
      },
    ),
    false,
  )

  // Empty diff on commit where file didn't change
  const emptyDiffCommit = commitFiles(
    producer,
    { 'template/base/universal/other.txt': { content: 'other\n' } },
    'touch other file',
    true,
  )
  assert.equal(
    canonicalRecipeMatches(member, 'app.txt', entryFor(hunk0Target), {
      version: 1,
      memberHead,
      producerRoot: producer,
      patches: [
        {
          commit: emptyDiffCommit,
          sourcePath: 'template/base/universal/app.txt',
          targetPath: 'app.txt',
        },
      ],
    }),
    false,
  )
})

test('canonicalRecipeCopyMatches verifies signed commit tree copy and rejects invalid recipes or mismatches', t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-proof-copy-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const signing = createSigningEnv(base)

  const producer = path.join(base, 'producer')
  initRepo(producer, 'https://github.com/example-org/vowen.git', signing)
  const member = path.join(base, 'member')
  initRepo(member, 'https://github.com/example-org/vowen-cli.git')

  commitFiles(
    producer,
    { 'template/base/universal/AGENTS.md': { content: '# Vowen\n' } },
    'root',
    true,
  )
  const secondCommit = commitFiles(
    producer,
    { 'template/base/universal/guide.md': { content: 'canonical guide\n' } },
    'guide',
    true,
  )
  const memberHead = writeMemberConfig(member)

  const validRecipe = {
    version: 1,
    memberHead,
    producerRoot: producer,
    patches: [
      {
        commit: secondCommit,
        sourcePath: 'template/base/universal/guide.md',
        targetPath: 'guide.md',
      },
    ],
  }

  assert.equal(
    canonicalRecipeCopyMatches(
      member,
      'guide.md',
      entryFor('canonical guide\n'),
      validRecipe,
    ),
    true,
  )
  assert.equal(
    canonicalRecipeCopyMatches(
      member,
      'guide.md',
      entryFor('different\n'),
      validRecipe,
    ),
    false,
  )
  assert.equal(
    canonicalRecipeCopyMatches(
      member,
      'other.md',
      entryFor('canonical guide\n'),
      validRecipe,
    ),
    false,
  )
  assert.equal(
    canonicalRecipeCopyMatches(
      member,
      'guide.md',
      entryFor('canonical guide\n'),
      validRecipe,
      { sourceAllowed: () => false },
    ),
    false,
  )
  assert.equal(
    canonicalRecipeCopyMatches(
      member,
      'guide.md',
      entryFor('canonical guide\n'),
      validRecipe,
      { producerAllowed: () => false },
    ),
    false,
  )
  assert.equal(
    canonicalRecipeCopyMatches(
      member,
      'guide.md',
      entryFor('canonical guide\n'),
      null,
    ),
    false,
  )
})

test('canonicalMemberCopyMatches checks producer HEAD, bundle manifest, and receipt copy/patch fallbacks', t => {
  const prevVowenDir = process.env['VOWEN_DIR']
  const prevHome = process.env['HOME']
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-proof-member-'))
  t.after(() => {
    if (prevVowenDir === undefined) {
      delete process.env['VOWEN_DIR']
    } else {
      process.env['VOWEN_DIR'] = prevVowenDir
    }
    if (prevHome === undefined) {
      delete process.env['HOME']
    } else {
      process.env['HOME'] = prevHome
    }
    rmSync(base, { recursive: true, force: true })
  })

  const emptyHome = path.join(base, 'home')
  mkdirSync(emptyHome, { recursive: true })
  process.env['HOME'] = emptyHome

  const signing = createSigningEnv(base)
  const producer = path.join(base, 'producer')
  initRepo(producer, 'https://github.com/example-org/vowen.git', signing)
  commitFiles(
    producer,
    { 'template/base/universal/AGENTS.md': { content: '# Vowen\n' } },
    'root',
    true,
  )
  const headCommit = commitFiles(
    producer,
    {
      'template/base/universal/guide.md': { content: 'from producer head\n' },
    },
    'add guide',
    true,
  )

  const member = path.join(base, 'member')
  initRepo(member, 'https://github.com/example-org/vowen-cli.git')
  const memberHead = commitFiles(
    member,
    {
      '.config/repo/vowen.json': {
        content: JSON.stringify({
          repoName: 'vowen-cli',
          repo: { type: 'solo' },
          release: { github: false },
        }),
      },
      'guide.md': { content: 'initial\n' },
    },
    'member init',
  )

  // 1. Producer HEAD match (also skips generated layers via `continue` when absent)
  process.env['VOWEN_DIR'] = producer
  assert.equal(
    canonicalMemberCopyMatches(
      member,
      'guide.md',
      entryFor('from producer head\n'),
    ),
    true,
  )
  assert.equal(
    canonicalMemberCopyMatches(member, 'guide.md', entryFor('unrelated\n')),
    false,
  )

  // 2. Bundle copy fallback when producer is unavailable
  process.env['VOWEN_DIR'] = ''
  const bundleSha = 'd'.repeat(40)
  const ref = `vowen-pack-${bundleSha}`
  const bundleContent = 'from bundle\n'
  const bundleHash = crypto.hash('sha256', Buffer.from(bundleContent), 'hex')
  mkdirSync(path.join(member, '.cache/vowen/vowen'), { recursive: true })
  writeFileSync(
    path.join(member, '.cache/vowen/vowen/bundle-applied'),
    `${ref}\n`,
  )
  mkdirSync(path.join(member, '.vowen/scripts/pack'), { recursive: true })
  writeFileSync(
    path.join(member, '.vowen/scripts/pack/canonical-proof.mts'),
    `console.log(JSON.stringify(${JSON.stringify({
      templateSha: bundleSha,
      files: { 'guide.md': bundleHash },
    })}))\n`,
  )
  assert.equal(
    canonicalMemberCopyMatches(member, 'guide.md', entryFor(bundleContent)),
    true,
  )

  // 3. Receipt copy and receipt patch fallbacks
  rmSync(path.join(member, '.cache'), { recursive: true, force: true })
  const receiptPath = canonicalReceiptPath(member)!
  mkdirSync(path.dirname(receiptPath), { recursive: true })

  writeFileSync(
    receiptPath,
    JSON.stringify({
      version: 1,
      memberHead,
      producerRoot: producer,
      patches: [
        {
          commit: headCommit,
          sourcePath: 'template/base/universal/guide.md',
          targetPath: 'guide.md',
        },
      ],
    }),
  )
  assert.equal(
    canonicalMemberCopyMatches(
      member,
      'guide.md',
      entryFor('from producer head\n'),
    ),
    true,
  )

  // Receipt patch fallback (commit changes guide.md from 'initial\n' -> 'patched\n')
  const patchBaseCommit = commitFiles(
    producer,
    { 'template/base/universal/patchable.txt': { content: 'initial\n' } },
    'patch base',
    true,
  )
  assert.ok(patchBaseCommit)
  const patchCommit = commitFiles(
    producer,
    { 'template/base/universal/patchable.txt': { content: 'patched\n' } },
    'patch delta',
    true,
  )
  const patchMemberHead = commitFiles(
    member,
    { 'patchable.txt': { content: 'initial\n' } },
    'add patchable baseline',
  )
  writeFileSync(
    receiptPath,
    JSON.stringify({
      version: 1,
      memberHead: patchMemberHead,
      producerRoot: producer,
      patches: [
        {
          commit: patchCommit,
          sourcePath: 'template/base/universal/patchable.txt',
          targetPath: 'patchable.txt',
        },
      ],
    }),
  )
  assert.equal(
    canonicalMemberCopyMatches(member, 'patchable.txt', entryFor('patched\n')),
    true,
  )
  assert.equal(
    canonicalMemberCopyMatches(member, 'patchable.txt', entryFor('nope\n')),
    false,
  )
})
