// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Pure slicing of a raw npm packument into the client's slim shapes — no
 *   network, no cache. `sliceVersionMeta` handles one version's `dist` /
 *   `_npmUser` fields; `slicePackument` wraps it with the top-level packument
 *   fields (`name`, `distTags`, `time.created` / `time.modified`).
 */

             
                    
                           
               
                      
                         

/**
 * Slice one raw version entry into its `PackumentVersionMetaSlim` shape.
 *
 * `trustedPublisher` / `staged` are only set when `_npmUser` is present on the
 * entry (i.e. the packument was fetched with `variant: 'full'`) — on the
 * abbreviated variant, trust signals are unknown rather than `false`.
 */
function sliceOneVersion(
  entry                     ,
  publishedAt                    ,
)                           {
  const dist = entry.dist
  const npmUser = entry._npmUser
  const slim                           = { time: publishedAt ?? '' }
  if (entry.deprecated !== undefined) {
    slim.deprecated = entry.deprecated
  }
  if (entry.engines !== undefined) {
    slim.engines = entry.engines
  }
  if (dist?.integrity !== undefined) {
    slim.integrity = dist.integrity
  }
  if (dist?.shasum !== undefined) {
    slim.shasum = dist.shasum
  }
  if (dist?.tarball !== undefined) {
    slim.tarball = dist.tarball
  }
  if (dist?.attestations !== undefined) {
    slim.attestations = dist.attestations
  }
  if (npmUser !== undefined) {
    slim.trustedPublisher = !!npmUser.trustedPublisher
    slim.staged = !!npmUser.approver
  }
  return slim
}

/**
 * Slice a raw packument into `PackumentMetaSlim` — the top-level fields the
 * client keeps (`name`, `distTags` with a guaranteed `latest` key,
 * `timeCreated` / `timeModified`, `lastSynced`) plus the per-version map from
 * `sliceVersionMeta`.
 */
function slicePackument(packument              )                    {
  const rawDistTags = packument['dist-tags'] ?? {}
  return {
    distTags: { latest: rawDistTags['latest'] ?? '', ...rawDistTags },
    lastSynced: Date.now(),
    name: packument.name ?? '',
    timeCreated: packument.time?.['created'],
    timeModified: packument.time?.['modified'],
    versions: sliceVersionMeta(packument),
  }
}

/**
 * Slice every version entry in a raw packument into `PackumentVersionMetaSlim`
 * records, keyed by version string.
 */
function sliceVersionMeta(
  packument              ,
  // Rationale: open string keys
)                                           {
  const rawVersions = packument.versions ?? {}
  const time = packument.time ?? {}
  // Rationale: open string keys
  const result                                           = {}
  const versions = Object.keys(rawVersions)
  for (let i = 0, { length } = versions; i < length; i += 1) {
    const version = versions[i] 
    result[version] = sliceOneVersion(rawVersions[version] , time[version])
  }
  return result
}
