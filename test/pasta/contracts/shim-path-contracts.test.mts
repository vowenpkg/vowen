import { expect, it } from 'vitest'
import {
  cmdShimRelPath,
  extractShimLinePath,
  installerPosixShimRelPath,
  installerWindowsShimRelPath,
  npmPosixShimRelPath,
  npmWindowsShimRelPath,
  posixShimRelPath,
} from '../../../packages/pasta/src/exe/path/resolve-shims.mts'

it.each(['npm', 'npx'])(
  'dispatches the supplied %s POSIX wrapper format',
  basename => {
    const variable = basename === 'npm' ? 'NPM_CLI_JS' : 'NPX_CLI_JS'
    const fixture = {
      basename,
      extLowered: '',
      source: `${variable}="$CLI_BASEDIR/node_modules/npm/bin/${basename}-cli.js"`,
    }
    expect(npmPosixShimRelPath(fixture)).toBe(
      `node_modules/npm/bin/${basename}-cli.js`,
    )
    expect(posixShimRelPath(fixture)).toBe(
      `node_modules/npm/bin/${basename}-cli.js`,
    )
    expect(posixShimRelPath({ ...fixture, basename: 'ordinary-cli' })).toBe('')
  },
)

it.each([
  ['"$basedir/first" wrong "\n"$basedir/second" "$@"', 'second'],
  ['"$basedir/" "$@"\n"$basedir/real" "$@"', 'real'],
  ['"$basedir/missing\n"$basedir/real" "$@"', 'real'],
  ['nothing here\n"$basedir/real" "$@"', 'real'],
  ['"$basedir/missing', ''],
])(
  'extracts only a complete shim target from fixture %s',
  (source, expected) => {
    expect(extractShimLinePath(source, '"$basedir/', '"', '" "$@"')).toBe(
      expected,
    )
  },
)

it('repairs only pnpm installer targets and supports an unquoted exec spelling', () => {
  expect(
    installerPosixShimRelPath({
      basename: 'pnpm',
      source: 'exec node $basedir/pnpm/bin/pnpm.cjs "$@"',
    }),
  ).toBe('../pnpm/bin/pnpm.cjs')
  expect(
    installerPosixShimRelPath({
      basename: 'other',
      source: 'exec node $basedir/pnpm/bin/other.cjs "$@"',
    }),
  ).toBe('pnpm/bin/other.cjs')
  expect(
    installerPosixShimRelPath({ basename: 'pnpm', source: 'exit 0' }),
  ).toBe('')
})

it('reads PowerShell wrapper targets and rejects unknown extensions', () => {
  const fixture = {
    basename: 'tool',
    extLowered: '.ps1',
    source: '& "$basedir/lib/tool.js" $args',
  }
  expect(cmdShimRelPath(fixture)).toBe('lib/tool.js')
  expect(installerWindowsShimRelPath(fixture)).toBe('lib/tool.js')
  expect(
    installerWindowsShimRelPath({ ...fixture, extLowered: '.invalid' }),
  ).toBe('')
  expect(cmdShimRelPath({ ...fixture, extLowered: '.invalid' })).toBe('')
  expect(
    npmWindowsShimRelPath({
      basename: 'npx',
      extLowered: '.ps1',
      source: '$NPX_CLI_JS="$PSScriptRoot/node_modules/npm/bin/npx-cli.js"',
    }),
  ).toBe('node_modules/npm/bin/npx-cli.js')
  expect(
    npmWindowsShimRelPath({
      basename: 'npx',
      extLowered: '.invalid',
      source: '',
    }),
  ).toBe('')
})
