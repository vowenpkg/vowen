import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

const platform = vi.hoisted(() => ({ windows: false }))
vi.mock(import('../../../packages/pasta/src/constants/platform.mts'), () => ({
  isWin32: () => platform.windows,
}))
import * as predicates from '../../../packages/pasta/src/paths/predicates.mts'
import * as shared from '../../../packages/pasta/src/paths/shared.mts'
import * as resolution from '../../../packages/pasta/src/paths/resolve.mts'
import * as conversion from '../../../packages/pasta/src/paths/conversion.mts'

beforeEach(() => {
  platform.windows = false
})

it('rejects nonstring results from a caller-owned Buffer conversion override', () => {
  const input = Buffer.from('caller/path')
  Object.defineProperty(input, 'toString', { value: () => 42 })
  expect(Buffer.isBuffer(input)).toBe(true)
  expect(predicates.isPath(input)).toBe(false)
  expect(predicates.isRelative(input)).toBe(false)
  expect(predicates.isUnixPath(input)).toBe(false)
})

it.each([
  ['', false],
  ['.', true],
  ['..', true],
  ['/tmp/file', true],
  ['relative/file', true],
  ['relative\\file', true],
  ['bare', false],
  ['@scope/name', false],
  ['@scope', false],
  ['@scope/name/file', true],
  ['@scope/name\\file', true],
  ['@/alias', true],
  ['https://example.test/a', false],
  ['git+ssh://example.test/a', false],
])('classifies raw path %s as %s', (input, expected) => {
  expect(predicates.isPath(input)).toBe(expected)
})

it.each([
  ['C:/folder', true],
  ['z:\\folder', true],
  ['C:', false],
  ['C:relative', false],
  ['1:/folder', false],
  ['C-folder', false],
  ['C:x', false],
  ['\\server\\share', true],
  ['', false],
])(
  'recognizes Windows absolute shape %s without accessing the filesystem',
  (input, expected) => {
    platform.windows = true
    expect(predicates.isAbsolute(input)).toBe(expected)
    expect(predicates.isRelative(input)).toBe(!expected)
  },
)

it.each([64, 65, 90, 91, 96, 97, 122, 123])(
  'checks drive-letter boundary code %s',
  code => {
    expect(predicates.isWindowsDeviceRoot(code)).toBe(
      [65, 90, 97, 122].includes(code),
    )
  },
)

it('converts buffer, URL, null and coercible path values without conflating separators', () => {
  expect(shared.pathLikeToString(Buffer.from('/tmp/a b'))).toBe('/tmp/a b')
  expect(shared.pathLikeToString(new URL('file:///tmp/a%20b'))).toBe('/tmp/a b')
  expect(shared.pathLikeToString(new URL('https://example.test/a%20b'))).toBe(
    '/a b',
  )
  expect(shared.pathLikeToString(null)).toBe('')
  expect(shared.pathLikeToString(undefined)).toBe('')
  expect(shared.pathLikeToString({ toString: () => 'custom/path' })).toBe(
    'custom/path',
  )
  expect(predicates.isRelative('')).toBe(true)
  expect(predicates.isUnixPath('/c/tools')).toBe(true)
  expect(predicates.isUnixPath('/tmp/tools')).toBe(false)
  expect(predicates.isNodeModules('a\\node_modules\\b')).toBe(true)
  expect(predicates.isNodeModules('my_node_modules')).toBe(false)
})

it.each(['/C:/a%20b', '/z:/a', '/!:not-drive', '/a', '/'])(
  'preserves decoded URL fallback pathname %s on a Windows capability fixture',
  pathname => {
    platform.windows = true
    expect(
      shared.pathLikeToString(new URL(`https://example.test${pathname}`)),
    ).toBe(decodeURIComponent(pathname))
  },
)

it('normalizes Windows comparison, MSYS drives and directional conversion', () => {
  platform.windows = true
  expect(shared.foldPathForCompare('C:\\Project\\')).toBe('c:/project')
  expect(shared.foldPathForCompare('/')).toBe('/')
  expect(shared.foldPathForCompare('C:/')).toBe('c:')
  expect(shared.msysDriveToNative('/c')).toBe('C:/')
  expect(shared.msysDriveToNative('/d/folder')).toBe('D:/folder')
  expect(shared.msysDriveToNative('/tmp/folder')).toBe('/tmp/folder')
  expect(conversion.fromUnixPath('/c/a/b')).toBe('C:\\a\\b')
  expect(conversion.toUnixPath('C:\\a\\b')).toBe('/c/a/b')
  expect(predicates.isPathWithinRoot('C:/PROJECT/a', 'c:/project/')).toBe(true)
  expect(predicates.isPathWithinRoot('C:/project-other', 'c:/project')).toBe(
    false,
  )
  expect(resolution.relative('/Folder/Child', '/folder/child')).toBe('')
  expect(resolution.relative('/Folder/Old', '/folder/New')).toBe('../New')
})

it('converts POSIX paths and strips exactly one relative prefix', () => {
  expect(conversion.fromUnixPath('a\\b')).toBe('a/b')
  expect(conversion.toUnixPath('a\\b')).toBe('a/b')
  expect(conversion.splitPath('')).toEqual([])
  expect(conversion.splitPath('a/b\\c')).toEqual(['a', 'b', 'c'])
  expect(conversion.trimLeadingDotSlash('././a')).toBe('./a')
  expect(conversion.trimLeadingDotSlash('.\\a')).toBe('a')
  expect(conversion.trimLeadingDotSlash('../a')).toBe('../a')
  expect(shared.normalizeSinglePathSegment('.', '')).toBe('.')
  expect(shared.normalizeSinglePathSegment('.', '/')).toBe('/')
})

it.each([
  ['/alpha/beta', '/alpha/gamma'],
  ['/alpha', '/alpha/beta'],
  ['/alpha/beta', '/alpha'],
  ['/', '/alpha'],
  ['/alpha', '/'],
  ['/a', '/ab'],
  ['/ab', '/a'],
  ['/a/b', '/a/b'],
  ['/a/./b', '/a/b'],
  ['/first/a/b', '/other/c'],
])(
  'resolves POSIX relative result from %s to %s against Node path values',
  (from, to) => {
    const expected = path.posix.relative(from, to)
    expect(resolution.relative(from, to)).toBe(expected)
    expect(resolution.relativeResolve(from, to)).toBe(expected)
  },
)

it('ignores empty or nonstring resolution entries and uses caller cwd for relative inputs', () => {
  expect(resolution.resolve()).toBe(shared.normalizePath(process.cwd()))
  expect(resolution.resolve('a', '', null, undefined, 42, 'b')).toBe(
    path.posix.resolve('a', 'b'),
  )
  expect(resolution.resolve('/ignored', '/base', 'child')).toBe('/base/child')
})

it.each([
  ['//', undefined],
  ['abc/', undefined],
  ['/abc', undefined],
  ['/a/', '/a/'],
  ['\\a\\b\\', '/a/b/'],
])('reads separator-wrapped selector %s as %s', (input, expected) => {
  expect(predicates.separatorWrappedSubstring(input)).toBe(expected)
})
