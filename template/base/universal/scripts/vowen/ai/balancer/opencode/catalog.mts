import { isBlockedProviderReference } from '../provider-policy.mts'

export interface OpenCodeCatalogEditor {
  readonly provider: {
    list(): ReadonlyArray<{
      provider: { id: string; canonical?: string | undefined }
      models: ReadonlyMap<
        string,
        {
          id?: unknown | undefined
          modelID?: unknown | undefined
          name?: unknown | undefined
          family?: unknown | undefined
        }
      >
    }>
  }
  readonly model: {
    remove(provider: string, model: string): void
  }
}

export function filterOpenCodeCatalog(catalog: OpenCodeCatalogEditor): void {
  for (const entry of catalog.provider.list()) {
    for (const [id, model] of entry.models) {
      if (
        [
          entry.provider.id,
          entry.provider.canonical,
          id,
          model.id,
          model.modelID,
          model.name,
          model.family,
        ].some(isBlockedProviderReference)
      ) {
        catalog.model.remove(entry.provider.id, id)
      }
    }
  }
}

export async function registerOpenCodeCatalogPolicy(catalog: {
  transform(
    callback: (editor: OpenCodeCatalogEditor) => void,
  ): Promise<{ dispose: () => Promise<void> }>
}): Promise<() => Promise<void>> {
  const registration = await catalog.transform(filterOpenCodeCatalog)
  return registration.dispose
}
