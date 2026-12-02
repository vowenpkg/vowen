import {
  findVowenRegions,
  findRepoRegions,
  repoBeginMarker,
  repoEndMarker,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/markers.mts'

export function spliceVowenOwnedCutouts(
  target: string,
  canonical: string,
): string {
  const lines = target.split(/\r?\n/)
  const vowenRegions = findVowenRegions(lines)
  const repoRegions = findRepoRegions(lines)
  const repoLines: string[] = []
  if (vowenRegions.length > 0) {
    const vowenLines = new Set<number>()
    for (const region of vowenRegions) {
      for (let index = region.start; index <= region.end; index += 1) {
        vowenLines.add(index)
      }
    }
    for (let index = 0, { length } = lines; index < length; index += 1) {
      if (vowenLines.has(index)) {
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
  const canonicalVowen = findVowenRegions(canonicalLines)
  const canonicalRepo = findRepoRegions(canonicalLines)
  const vowenBody =
    canonicalVowen.length > 0
      ? canonicalLines.slice(
          canonicalVowen[0]!.start + 1,
          canonicalVowen[0]!.end,
        )
      : canonicalRepo.length > 0
        ? canonicalLines.filter(
            (_, index) =>
              !canonicalRepo.some(
                region => index >= region.start && index <= region.end,
              ),
          )
        : canonicalLines
  const body = trimCutoutLines(vowenBody)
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
