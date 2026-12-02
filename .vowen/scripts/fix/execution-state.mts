import { changedFixWrites } from './ownership.mts'
import type { FixContext, FixStep } from './plan.mts'

export function completedFixContext(
  context: FixContext,
  before: ReadonlyMap<string, string | undefined>,
  generatedArtifacts: string[],
  ownedFiles: Set<string>,
  ownedFileHashes: Map<string, string>,
  exitCode: number,
  step: FixStep,
): FixContext {
  if (exitCode !== 0) {
    return context
  }
  generatedArtifacts.push(...(step.outputs ?? []))
  for (const [file, digest] of changedFixWrites(context, before)) {
    ownedFiles.add(file)
    ownedFileHashes.set(file, digest)
  }
  return {
    ...context,
    ownedFileHashes: Object.fromEntries(
      [...ownedFileHashes].toSorted(([left], [right]) =>
        left.localeCompare(right),
      ),
    ),
    ownedFiles: [...ownedFiles].toSorted(),
  }
}
