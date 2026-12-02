import path from 'node:path'

const MARKER = '# Vowen managed pnpm PATH'
const ACTIVATION = [
  '',
  MARKER,
  'if [[ -x "$HOME/.vowen/_vowen/bin/pnpm" ]]; then',
  '  typeset -U path',
  '  path=("$HOME/.vowen/_vowen/bin" $path)',
  '  export PATH',
  'fi',
  '',
].join('\n')

export function planManagedPnpmProbes(platform, rackDir, binDir) {
  const windows = platform === 'win32'
  const platformPath = windows ? path.win32 : path.posix
  return [
    {
      file: platformPath.join(rackDir, windows ? 'pnpm.exe' : 'pnpm'),
      args: ['--version'],
      shell: false,
      timeout: 5000,
    },
    {
      file: platformPath.join(binDir, windows ? 'pnpm.cmd' : 'pnpm'),
      args: ['--version'],
      shell: windows,
      timeout: 5000,
    },
  ]
}

export function managedZshStartupContent(file, current) {
  if (current.endsWith(ACTIVATION)) {
    return current
  }
  if (current.includes(MARKER) && !current.includes(ACTIVATION)) {
    throw new Error(
      `Managed pnpm activation failed. Where: ${file}. Saw: modified managed PATH block; wanted: the generated block. Fix: remove that block and retry setup.`,
    )
  }
  return current.replaceAll(ACTIVATION, '') + ACTIVATION
}
