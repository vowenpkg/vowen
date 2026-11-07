import {
  findKeelRegions,
  findRepoRegions,
  repoBeginMarker,
  repoEndMarker,
} from '../../../.claude/hooks/vowen/_shared/vowen-markers.mts'

export function spliceKeelOwnedCutouts(
  target: string,
  canonical: string,
): string {
  const lines = target.split(/\r?\n/)
  const keelRegions = findKeelRegions(lines)
  const repoRegions = findRepoRegions(lines)
  const repoLines: string[] = []
  if (keelRegions.length > 0) {
    const keelLines = new Set<number>()
    for (const region of keelRegions) {
      for (let index = region.start; index <= region.end; index += 1) {
        keelLines.add(index)
      }
    }
    for (let index = 0, { length } = lines; index < length; index += 1) {
      if (keelLines.has(index)) {
        continue
      }
      if (
        repoRegions.some(
          region => index === region.start || index === region.end,
        )
      ) {
        continue
      }
      repoLines.push(lines[index]!)
    }
  } else if (repoRegions.length > 0) {
    for (const region of repoRegions) {
      repoLines.push(...lines.slice(region.start + 1, region.end))
    }
  } else {
    repoLines.push(...lines)
  }

  const canonicalLines = canonical.split(/\r?\n/)
  const canonicalKeel = findKeelRegions(canonicalLines)
  const canonicalRepo = findRepoRegions(canonicalLines)
  const keelBody =
    canonicalKeel.length > 0
      ? canonicalLines.slice(
          canonicalKeel[0]!.start + 1,
          canonicalKeel[0]!.end,
        )
      : canonicalRepo.length > 0
        ? canonicalLines.filter(
            (_, index) =>
              !canonicalRepo.some(
                region => index >= region.start && index <= region.end,
              ),
          )
        : canonicalLines
  const body = trimCutoutLines(keelBody)
  const repo = trimCutoutLines(repoLines)
  return [
    ...body,
    repoBeginMarker('hash'),
    ...repo,
    repoEndMarker('hash'),
    '',
  ].join('\n')
}

function trimCutoutLines(lines: readonly string[]): string[] {
  const result = [...lines]
  while (result[0]?.trim() === '') {
    result.shift()
  }
  while (result.at(-1)?.trim() === '') {
    result.pop()
  }
  return result
}
