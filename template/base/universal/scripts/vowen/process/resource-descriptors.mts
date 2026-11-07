import type { ResourceDescriptorProbe } from './resource-types.mts'

// lsof emits a compact stateful record stream.
// oxlint-disable-next-line complexity -- lsof records
export function parseResourceDescriptorEvidence(out: string): {
  readonly cwds: ReadonlyMap<number, string>
  readonly descriptors: ReadonlyMap<number, ResourceDescriptorProbe>
} {
  const descriptors = new Map<number, ResourceDescriptorProbe>()
  const cwds = new Map<number, string>()
  let pid: number | undefined
  let descriptor: string | undefined
  const fieldsByPid = new Map<
    number,
    Map<string, { name?: string | undefined; type?: string | undefined }>
  >()
  const lines = out.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.startsWith('p')) {
      pid = Number(line.slice(1))
      descriptor = undefined
    } else if (line.startsWith('f')) {
      descriptor = line.slice(1)
      if (pid) {
        const fields = fieldsByPid.get(pid) ?? new Map()
        fields.set(descriptor, {})
        fieldsByPid.set(pid, fields)
      }
    } else if (line.startsWith('t')) {
      if (pid && descriptor) {
        const field = fieldsByPid.get(pid)?.get(descriptor)
        if (field) {
          field.type = line.slice(1).toUpperCase()
        }
      }
    } else if (line.startsWith('n') && pid && descriptor) {
      const field = fieldsByPid.get(pid)?.get(descriptor)
      if (field) {
        field.name = line.slice(1)
      }
    }
  }
  for (const [processId, fields] of fieldsByPid) {
    const openFileCount = [...fields.keys()].filter(fd =>
      /^\d+[rwu]?$/.test(fd),
    ).length
    const cwd = fields.get('cwd')?.name
    if (cwd !== undefined) {
      cwds.set(processId, cwd)
    }
    const input = fields.get('0')
    const stdout = fields.get('1')
    const stderr = fields.get('2')
    const alternateTransportDisconnected = [...fields].every(
      ([fd, field]) =>
        ['0', '1', '2', 'cwd'].includes(fd) ||
        (field.name !== undefined &&
          ['CHR', 'DIR', 'KQUEUE', 'REG'].includes(field.type ?? '')),
    )
    const inputDisconnected =
      input?.type === 'UNIX'
        ? input.name?.endsWith('->(none)') === true
        : input?.type === 'CHR' && input.name === '/dev/null'
    descriptors.set(
      processId,
      input && stderr && stdout
        ? {
            alternateTransportDisconnected,
            input: inputDisconnected ? 'disconnected' : 'unknown',
            openFileCount,
            ok: true,
            outputDisconnected:
              stdout.type === 'CHR' &&
              stdout.name === '/dev/null' &&
              stderr.type === 'CHR' &&
              stderr.name === '/dev/null',
          }
        : {
            alternateTransportDisconnected: false,
            input: 'unknown',
            openFileCount,
            ok: false,
            outputDisconnected: false,
          },
    )
  }
  return { cwds, descriptors }
}
