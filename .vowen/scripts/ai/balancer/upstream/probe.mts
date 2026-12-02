import type { UpstreamAddress } from '../transport.mts'

type UpstreamProbe = (upstream: UpstreamAddress) => Promise<boolean>
type PendingProbe = { host: string; port: number; result: Promise<boolean> }

const pendingProbes = new WeakMap<UpstreamProbe, PendingProbe>()

export async function probeUpstreamOnce(
  probe: UpstreamProbe,
  upstream: UpstreamAddress,
): Promise<boolean> {
  const pending = pendingProbes.get(probe)
  if (pending?.host === upstream.host && pending.port === upstream.port) {
    return pending.result
  }
  const entry: PendingProbe = {
    host: upstream.host,
    port: upstream.port,
    result: Promise.resolve().then(() => probe(upstream)),
  }
  pendingProbes.set(probe, entry)
  try {
    return await entry.result
  } finally {
    if (pendingProbes.get(probe) === entry) {
      pendingProbes.delete(probe)
    }
  }
}
