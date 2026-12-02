import type { Profiler } from 'node:inspector'

export function mergeScriptCovs(
  scripts: Profiler.ScriptCoverage[],
): Profiler.ScriptCoverage | undefined
