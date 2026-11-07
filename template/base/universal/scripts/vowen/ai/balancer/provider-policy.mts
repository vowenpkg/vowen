// Match vendor tokens in provider names, reseller model IDs, and endpoint hosts.
const BLOCKED_VENDOR_PATTERN =
  /(?:^|[^a-z0-9])(?:kimi(?:code|coding|forcoding)?|moonshot(?:ai)?)(?=$|[^a-z0-9]|[0-9])/i

export const BLOCKED_PROVIDER_MESSAGE =
  'Provider blocked. Where: ai-balancer routing. ' +
  'Saw: a Moonshot or Kimi provider, model, or endpoint; wanted an admitted provider. ' +
  'Fix: select another provider and model in the local client settings.'

export function isBlockedProviderReference(value: unknown): boolean {
  return typeof value === 'string' && BLOCKED_VENDOR_PATTERN.test(value)
}

export function filterAllowedModelIds(ids: readonly string[]): string[] {
  return ids.filter(id => !isBlockedProviderReference(id))
}

export function assertProviderAllowed(...references: unknown[]): void {
  if (references.some(isBlockedProviderReference)) {
    throw new Error(BLOCKED_PROVIDER_MESSAGE)
  }
}
