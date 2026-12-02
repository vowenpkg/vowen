export type AppIdentifierState = 'absent' | 'ambiguous' | 'ready' | 'unreadable'

export type DeveloperIdProfileState =
  | 'absent'
  | 'ambiguous'
  | 'invalid'
  | 'invalid-content'
  | 'inspection-error'
  | 'ready'
  | 'unreadable'

export interface DeveloperIdProfilePlanInput {
  appIdentifier: AppIdentifierState
  hasSigningIdentity: boolean
  profile: DeveloperIdProfileState
  replace: boolean
}

export type DeveloperIdProfileDecision =
  | { kind: 'create'; registerAppId: boolean }
  | { kind: 'refuse'; reason: string }
  | { kind: 'replace'; registerAppId: boolean }
  | { kind: 'reuse' }

export function decideDeveloperIdProfilePlan(
  input: DeveloperIdProfilePlanInput,
): DeveloperIdProfileDecision {
  const cfg = { __proto__: null, ...input } as DeveloperIdProfilePlanInput
  if (!cfg.hasSigningIdentity) {
    return {
      kind: 'refuse',
      reason: 'the login keychain has no unique valid Developer ID identity',
    }
  }
  if (
    cfg.appIdentifier === 'ambiguous' ||
    cfg.appIdentifier === 'unreadable' ||
    cfg.profile === 'ambiguous' ||
    cfg.profile === 'invalid-content' ||
    cfg.profile === 'inspection-error' ||
    cfg.profile === 'unreadable'
  ) {
    return {
      kind: 'refuse',
      reason: 'the Apple portal state is unreadable or ambiguous',
    }
  }
  if (cfg.profile === 'ready') {
    return { kind: 'reuse' }
  }
  const registerAppId = cfg.appIdentifier === 'absent'
  if (cfg.profile === 'invalid') {
    return cfg.replace
      ? { kind: 'replace', registerAppId }
      : {
          kind: 'refuse',
          reason:
            'the exact profile exists but fails validation; pass --replace to regenerate it',
        }
  }
  return { kind: 'create', registerAppId }
}

export function renderDeveloperIdProfilePlan(
  decision: DeveloperIdProfileDecision,
): string {
  switch (decision.kind) {
    case 'refuse':
      return `[refuse] ${decision.reason}`
    case 'reuse':
      return '[reuse] the exact Developer ID provisioning profile is valid.'
    case 'replace':
      return '[replace] remove the invalid exact profile, generate its replacement, download it, and validate the reread. Pass --drive to execute.'
    case 'create': {
      const prerequisites = decision.registerAppId
        ? ['register the explicit App ID']
        : []
      return `[create] ${prerequisites.length ? `${prerequisites.join(', ')}, then ` : ''}generate, download, and validate the Developer ID provisioning profile. Pass --drive to execute.`
    }
  }
}
