// Expected values come from independent models, never from the function under test.
import { createHash } from 'node:crypto'
export function random(seed) {
  let state = seed >>> 0
  return max => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state % max
  }
}
const tokens = [
  '',
  ' ',
  '\t',
  'é',
  '😀',
  '\0',
  'a',
  '..',
  '$HOME',
  '`echo x`',
  '\u2028',
  '\uFEFF',
]
const text = r =>
  Array.from({ length: r(12) }, () => tokens[r(tokens.length)]).join('')
const values = r => Array.from({ length: r(30) }, () => r(9) - 4)
export const contracts = [
  ...[
    ['package-path-is-file', 'isPackageJsonFile', 'file'],
    ['package-path-dirname', 'resolvePackageJsonDirname', 'dirname'],
    ['package-path-manifest', 'resolvePackageJsonPath', 'path'],
  ].map(([id, method, result]) => ({
    id,
    entry: 'utility/paths/packages',
    method,
    source: 'packages/pasta/src/paths/packages.mts',
    generate(r) {
      // Build paths from components with independently specified normalized roots.
      const roots = [
        ['', '', '/'],
        ['./', '', '/'],
        ['../', '../', '/'],
        ['/work/', '/work/', '/'],
        ['C:\\work\\', 'C:/work/', '\\'],
        ['C:', 'C:', '\\'],
        ['\\\\host\\share\\', '//host/share/', '\\'],
        ['/c/', '/c/', '/'],
      ]
      const [prefix, canonical, separator] = roots[r(65_536) >>> 13]
      const parts = Array.from({ length: 1 + r(4) }, () => 'repo-' + r(100))
      const leaf = ['package.json', 'PACKAGE.json', 'library'][r(3)]
      const trailing = Boolean(r(65_536) >>> 15)
      const input =
        prefix + [...parts, leaf].join(separator) + (trailing ? separator : '')
      const directory = canonical + parts.join('/')
      const full = directory + '/' + leaf
      const file = leaf === 'package.json' && !trailing
      const expected = {
        file,
        dirname: file ? directory : full,
        path: file ? full : full + '/package.json',
      }
      return { args: [input], expected: expected[result] }
    },
  })),
  {
    id: 'package-query-regexp',
    entry: 'utility/eco/manifest/find-packages',
    method: 'jsFindPackages',
    source: 'packages/pasta/src/eco/manifest/find-packages.mts',
    invoke: `const [lockfile, options] = args
      const regex = new RegExp(options.pattern, options.flags)
      regex.lastIndex = options.lastIndex
      const result = subject(lockfile, regex)
      assert.equal(regex.lastIndex, options.lastIndex)
      assert.deepEqual(subject(lockfile, regex), result)
      return result`,
    generate(r) {
      const packages = []
      const expected = []
      for (let index = 0, length = r(20); index < length; index += 1) {
        const matches = Boolean(r(2))
        const item = {
          name: (matches ? 'hit-' : 'miss-') + r(20),
          version: '1.0.' + r(4),
        }
        packages.push(item)
        if (matches) {
          expected.push(item)
        }
      }
      return {
        args: [
          { packages },
          {
            pattern: '^hit-',
            flags: ['', 'g', 'y', 'gy'][r(65_536) >>> 14],
            lastIndex: r(12),
          },
        ],
        expected,
      }
    },
  },
  {
    id: 'storage-paths',
    entry: 'utility/storage-paths',
    method: 'storagePaths',
    source: 'packages/pasta/src/storage-paths.mts',
    generate(r) {
      const root = '/projects/project-' + r(10_000)
      const options = { root, platform: 'posix' }
      const expected = { root }
      for (const kind of ['cache', 'state', 'dlx']) {
        if (r(2)) {
          options[kind] = '/private/' + kind + '-' + r(10_000)
          expected[kind] = options[kind]
        } else {
          expected[kind] = root + '/' + kind
        }
      }
      return { args: [options], expected }
    },
  },
  {
    id: 'array-chunk',
    entry: 'utility/arrays/chunk',
    method: 'arrayChunk',
    source: 'packages/pasta/src/arrays/chunk.mts',
    codemod: 'array-chunk',
    generate(r) {
      const input = values(r),
        size = 1 + r(12),
        expected = []
      let current = []
      for (const item of input) {
        current.push(item)
        if (current.length === size) {
          expected.push(current)
          current = []
        }
      }
      if (current.length) {
        expected.push(current)
      }
      return { args: [input, size], expected }
    },
  },
  {
    id: 'array-unique',
    entry: 'utility/arrays/unique',
    method: 'arrayUnique',
    source: 'packages/pasta/src/arrays/unique.mts',
    codemod: 'array-unique',
    generate(r) {
      const input = values(r),
        expected = []
      for (const value of input) {
        if (!expected.includes(value)) {
          expected.push(value)
        }
      }
      return { args: [input], expected }
    },
  },
  {
    id: 'split-lines',
    entry: 'utility/strings/lines',
    method: 'splitLines',
    source: 'packages/pasta/src/strings/lines.mts',
    codemod: 'strings/lines',
    generate(r) {
      const parts = Array.from({ length: 1 + r(12) }, () => text(r)),
        options = { trim: !!r(2), skipEmpty: !!r(2) }
      // One separator convention per case avoids adjacent CR+LF becoming one separator.
      const input = parts.join(['\n', '\r', '\r\n'][r(3)])
      const expected = parts
        .map(s => (options.trim ? s.trim() : s))
        .filter(s => !options.skipEmpty || s.length)
      return { args: [input, options], expected }
    },
  },
  {
    id: 'env-boolean',
    entry: 'utility/env/boolean',
    method: 'envAsBoolean',
    source: 'packages/pasta/src/env/boolean.mts',
    codemod: 'env/boolean',
    generate(r) {
      const choices = [
        null,
        false,
        true,
        0,
        1,
        '',
        'true',
        'TRUE',
        '1',
        'yes',
        ' yes ',
        ' false ',
        'no',
        ' TRUE ',
        text(r),
      ]
      const value = choices[r(choices.length)],
        options = { trim: !!r(2), defaultValue: !!r(2) }
      const normalized =
        typeof value === 'string'
          ? options.trim
            ? value.trim()
            : value
          : value
      const expected =
        normalized === null || normalized === ''
          ? options.defaultValue
          : typeof normalized === 'string'
            ? /^(1|true|yes)$/i.test(normalized)
            : Boolean(normalized)
      return { args: [value, options], expected }
    },
  },
  {
    id: 'blank-string',
    entry: 'utility/strings/predicates',
    method: 'isBlankString',
    source: 'packages/pasta/src/strings/predicates.mts',
    codemod: 'strings/predicates',
    generate(r) {
      const value = [null, 0, false, {}, [], text(r)][r(6)]
      return {
        args: [value],
        expected: typeof value === 'string' && value.trim().length === 0,
      }
    },
  },
  {
    id: 'nonempty-string',
    entry: 'utility/strings/predicates',
    method: 'isNonEmptyString',
    source: 'packages/pasta/src/strings/predicates.mts',
    codemod: 'strings/predicates',
    generate(r) {
      const value = [null, 0, false, {}, [], text(r)][r(6)]
      return {
        args: [value],
        expected: typeof value === 'string' && value !== '',
      }
    },
  },
  {
    id: 'split-path',
    entry: 'utility/paths/conversion',
    method: 'splitPath',
    source: 'packages/pasta/src/paths/conversion.mts',
    generate(r) {
      const parts = Array.from({ length: 1 + r(9) }, () => text(r)),
        input = parts.join(r(2) ? '/' : '\\')
      return { args: [input], expected: input === '' ? [] : parts }
    },
  },
  {
    id: 'trim-dot-path',
    entry: 'utility/paths/conversion',
    method: 'trimLeadingDotSlash',
    source: 'packages/pasta/src/paths/conversion.mts',
    generate(r) {
      const prefix = [
          './',
          '.\\',
          '../',
          '..\\',
          '',
          '/',
          'C:\\',
          '\\\\server\\share\\',
        ][r(8)],
        body = 'file' + text(r)
      return {
        args: [prefix + body],
        expected: (prefix === './' || prefix === '.\\' ? '' : prefix) + body,
      }
    },
  },
  {
    id: 'sha256',
    entry: 'utility/sha256',
    method: 'sha256',
    source: 'packages/pasta/src/sha256.mts',
    generate(r) {
      const value = text(r)
      return {
        args: [value],
        expected: createHash('sha256')
          .update(Buffer.from(value, 'utf8'))
          .digest('hex'),
      }
    },
  },
]

const filesystemImports = `import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'`
for (const method of ['safeDelete', 'safeDeleteSync']) {
  contracts.push({
    id: method === 'safeDelete' ? 'safe-delete-async' : 'safe-delete-sync',
    entry: 'utility/safe-delete',
    method,
    source: 'packages/pasta/src/safe-delete.mts',
    imports: filesystemImports,
    invoke: `const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-delete-case-'));
    try {
      writeFileSync(path.join(root, 'target'), 'data'); writeFileSync(path.join(root, 'sibling'), 'keep');
      let rejected = false;
      try { await subject(args[0], { root }) } catch { rejected = true }
      return { rejected, targetExists: existsSync(path.join(root, 'target')), siblingExists: existsSync(path.join(root, 'sibling')) }
    } finally { rmSync(root, { recursive: true, force: true }) }`,
    generate(r) {
      const value = [
        'target',
        'missing',
        '.',
        '..',
        '../escape',
        '/absolute',
        'C:\\Windows',
        'a/../target',
        '.git/config',
        '',
      ][r(10)]
      return {
        args: [value],
        expected: {
          rejected: value !== 'target' && value !== 'missing',
          targetExists: value !== 'target',
          siblingExists: true,
        },
      }
    },
  })
}
contracts.push({
  id: 'run-arguments',
  testTimeout: 30_000,
  entry: 'utility/run',
  method: 'run',
  source: 'packages/pasta/src/run.mts',
  invoke: `return JSON.parse(subject(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args[0]], { timeout: 20_000 }))`,
  generate(r) {
    const args = Array.from({ length: r(8) }, () =>
      text(r).replaceAll('\0', ''),
    )
    return { args: [args], expected: args }
  },
})
contracts.push({
  id: 'read-json',
  entry: 'utility/read-json',
  method: 'readJson',
  source: 'packages/pasta/src/read-json.mts',
  imports: filesystemImports.replace('existsSync, ', ''),
  invoke: `const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-json-case-')); try { const file = path.join(root, 'data.json'); writeFileSync(file, JSON.stringify(args[0])); return subject(file) } finally { rmSync(root, { recursive: true, force: true }) }`,
  generate(r) {
    const value = { name: text(r), values: values(r), enabled: !!r(2) }
    return { args: [value], expected: value }
  },
})
for (const method of ['pAllKeyed', 'pAllSettledKeyed']) {
  contracts.push({
    id: method === 'pAllKeyed' ? 'promise-all-keyed' : 'promise-settled-keyed',
    entry: 'utility/promises/all-keyed',
    method,
    source: 'packages/pasta/src/promises/all-keyed.mts',
    invoke: `const inputs = Object.fromEntries(args[0].map(([key, value]) => [key, Promise.resolve(value)])); const result = await subject(inputs); return { nullPrototype: Object.getPrototypeOf(result) === null, entries: Object.entries(result) }`,
    generate(r) {
      const entries = [
        ['__proto__', text(r)],
        ['constructor', values(r)],
        ['normal', !!r(2)],
      ]
      return {
        args: [entries],
        expected: {
          nullPrototype: true,
          entries:
            method === 'pAllKeyed'
              ? entries
              : entries.map(([key, value]) => [
                  key,
                  { status: 'fulfilled', value },
                ]),
        },
      }
    },
  })
}
