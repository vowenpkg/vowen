// MIT licensed. See LICENSE in the generated library.

import { SEC } from '../constants/units.mts'

export const POWER_PROBE_TIMEOUT_MS = 2 * SEC
export async function withPowerProbeDeadline(probe, fallback) {
  const controller = new AbortController()
  return await new Promise(resolve => {
    const timer = setTimeout(() => {
      controller.abort()
      resolve(fallback)
    }, POWER_PROBE_TIMEOUT_MS)
    function finishPowerProbe(value) {
      clearTimeout(timer)
      resolve(value)
    }
    void probe(controller.signal).then(finishPowerProbe, () =>
      finishPowerProbe(fallback),
    )
  })
}
