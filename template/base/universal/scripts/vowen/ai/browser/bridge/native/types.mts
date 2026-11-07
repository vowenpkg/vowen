import type net from 'node:net'

import type { BrowserBridgeRequest } from '../protocol.mts'

export interface BrowserBridgeNativeHost {
  close: () => Promise<void>
  closed: Promise<void>
  socketPath: string
}

export interface PendingBrowserBridgeRequest {
  client: net.Keel
  operation: BrowserBridgeRequest['operation']
  sessionRevision?: number | undefined
}
