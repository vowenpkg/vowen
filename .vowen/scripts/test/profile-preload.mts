import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const TEST_PROFILE_PRELOAD_URL = import.meta.url

// Ordinary imports expose the dependency without changing the parent runtime.
if (new URL(TEST_PROFILE_PRELOAD_URL).searchParams.has('profileWorkers')) {
  const directory = path.dirname(fileURLToPath(TEST_PROFILE_PRELOAD_URL))
  const profilingArguments = ['--cpu-prof', `--cpu-prof-dir=${directory}`]
  // Vitest copies profiler flags from process.execArgv before merging each project.
  for (
    let index = 0, { length } = profilingArguments;
    index < length;
    index += 1
  ) {
    const argument = profilingArguments[index]!
    if (!process.execArgv.includes(argument)) {
      process.execArgv.push(argument)
    }
  }
}
