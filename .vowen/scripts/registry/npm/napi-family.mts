const DOTTED_TARGET_TOKEN_RE = /\.(?:exe|node|wasm)(?:[.-]|$)/

export function expandNapiFamilyForTargets(
  meta: string,
  targets: readonly string[],
): string[] | undefined {
  if (DOTTED_TARGET_TOKEN_RE.test(meta)) {
    return undefined
  }
  return [meta, ...targets.map(target => `${meta}.node-${target}`)]
}
