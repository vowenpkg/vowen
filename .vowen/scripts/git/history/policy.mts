export interface HistoryPolicyConfig {
  readonly rosterMember: boolean
  readonly repository: string
  readonly visibility: 'public' | 'private' | 'internal' | undefined
  readonly squashOptIn: boolean
  readonly destinationsMatch: boolean
}

export type HistoryPolicy =
  | { readonly mode: 'squash'; readonly reason: string }
  | { readonly mode: 'consolidate'; readonly reason: string }
  | { readonly mode: 'none'; readonly reason: string }

export function selectHistoryPolicy(
  config: HistoryPolicyConfig,
): HistoryPolicy {
  if (!config.rosterMember || !config.destinationsMatch) {
    return { mode: 'none', reason: 'A matching vowen destination is required.' }
  }
  if (config.repository.toLowerCase() === 'example-org/vowen') {
    return { mode: 'squash', reason: 'Vowen keeps one commit.' }
  }
  if (config.visibility !== 'private' && config.visibility !== 'public') {
    return { mode: 'none', reason: 'Repository visibility is not supported.' }
  }
  if (config.visibility === 'public') {
    return { mode: 'consolidate', reason: 'Preserve released public history.' }
  }
  if (config.squashOptIn) {
    return {
      mode: 'squash',
      reason: 'Private repository opted into squashing.',
    }
  }
  return { mode: 'none', reason: 'Private repository has not opted in.' }
}
