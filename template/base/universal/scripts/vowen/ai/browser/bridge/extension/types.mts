import type { GithubDeviceApplication } from '../protocol.mts'
import type { CratesTokenTransport } from '../crates-token-schema.mts'
import type { TrustedPublisherPermissionBinding } from '../protocol/contract.mts'

export interface BrowserBridgeActionResult {
  action?: string | undefined
  advanced?: boolean | undefined
  cooldownSelected?: boolean | undefined
  outcome?: string | undefined
  selected?: boolean | undefined
  state?: string | undefined
  verified?: boolean | undefined
  [key: string]: unknown
}

export interface BrowserBridgeInput {
  crate?: string | undefined
  environmentName?: string | undefined
  label?: string | undefined
  crates?: string[] | undefined
  transport?: CratesTokenTransport | undefined
  application?: GithubDeviceApplication | undefined
  account: string
  artifactRef: string
  bundleIdentifier: string
  certificateLabel: string
  code: string
  csrPath: string
  description: string
  desired: {
    allowManageDistTags: boolean
    allowNpmPublish: boolean
    environmentName: string
    repositoryName: string
    repositoryOwner: string
    workflowFilename: string
  }
  expected?: TrustedPublisherPermissionBinding | undefined
  permissionChanges?: { manageDistTags: true } | undefined
  previous: BrowserBridgeInput['desired'] | null
  entity: string
  expectedLogin?: string | undefined
  expectedOrigin?: string | undefined
  mode: string
  org: string
  organization?: string | undefined
  packageFilter: string
  packageName: string
  pageId: string
  profileName: string
  profileUuid: string
  provider?: string | undefined
  repository: string
  repositoryName?: string | undefined
  repositoryOwner?: string | undefined
  role: string
  shasum?: string | undefined
  stageId?: string | undefined
  team: string
  teamId: string
  version?: string | undefined
  workflowFilename?: string | undefined
}

export interface BrowserBridgeRequest {
  operation: string
  payload: {
    action: string
    authCommand?: string | undefined
    browserId: string
    confirmationAction?: string | undefined
    confirmationId?: string | undefined
    confirmationInput?: BrowserBridgeInput | undefined
    deadline: number
    input: BrowserBridgeInput
    nonce: string
    reason: string
    preserveTab?: boolean | undefined
    structured?: boolean | undefined
    targetUrl: string
    taskName: string
    tabId?: number | undefined
  }
  requestId: string
  sessionId: string
  sessionRevision: number
}

export interface BrowserBridgeSession {
  stagedApproval?:
    | { account: string; documentId: string; stageId: string }
    | undefined
  authCommand?: string | undefined
  artifacts: Record<string, string>
  browserId: string
  confirmationGrant?:
    | {
        action: string
        digest: string
        documentId?: string | undefined
        expiresAt: number
        id: string
        resource: string
        target: string
      }
    | undefined
  revision: number
  sharedTabGroup?: boolean | undefined
  preserveTab?: boolean | undefined
  helpId?: string | undefined
  sessionId: string
  state: string
  tabId: number
  target: string
  taskName: string
  windowId: number
}
