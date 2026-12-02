// MIT licensed. See LICENSE in the generated library.

import { withPowerProbeDeadline } from './util.mts'

export async function getPowerSnapshot() {
  return await withPowerProbeDeadline(
    async () => {
      const host = globalThis.navigator
      if (
        !host ||
        typeof host !== 'object' ||
        !('getBattery' in host) ||
        typeof host.getBattery !== 'function'
      ) {
        return {
          __proto__: null,
          state: 'unknown',
          batteryPercent: undefined,
        }
      }
      const battery = await host.getBattery()
      if (!battery || typeof battery !== 'object') {
        return {
          __proto__: null,
          state: 'unknown',
          batteryPercent: undefined,
        }
      }
      const charging = 'charging' in battery ? battery.charging : undefined
      const level = 'level' in battery ? battery.level : undefined
      return {
        __proto__: null,
        state:
          typeof charging === 'boolean'
            ? charging
              ? 'ac'
              : 'battery'
            : 'unknown',
        batteryPercent:
          typeof level === 'number' &&
          Number.isFinite(level) &&
          level >= 0 &&
          level <= 1
            ? Math.round(level * 100)
            : undefined,
      }
    },
    {
      __proto__: null,
      state: 'unknown',
      batteryPercent: undefined,
    },
  )
}

export async function getPowerState() {
  return (await getPowerSnapshot()).state
}
