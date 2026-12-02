import type { GhAssetOriginType } from '../../lib/external-tools-schema.mts'

export declare function installPnpm(
  platform?: string,
  options?: {
    activate?: boolean | undefined
    tool?: GhAssetOriginType
    offline?: boolean | undefined
  },
): string
