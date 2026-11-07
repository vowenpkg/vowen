import { readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export interface TestProfileHotspot {
  functionName: string
  url: string
  line: number
  samples: number
  sampledMs: number
  samplePercent: number
}

export interface TestCpuProfile {
  file: string
  processId: number | undefined
  threadId: number | undefined
  durationMs: number
  sampledMs: number
  unattributedMs: number
  negativeDeltaCount: number
  reorderedSampleCount: number
  workerEvidence: boolean
  vitestWorkerEvidence: boolean
  testFiles: string[]
  hotspots: TestProfileHotspot[]
}

export interface TestProfileTiming {
  minMs: number
  medianMs: number
  maxMs: number
  standardDeviationMs?: number | undefined
  standardDeviationSamples: number
}

export function summarizeTestProfileTiming(
  runs: Array<{ elapsedMs: number; exitCode: number }>,
  options: { profilingEnabled: boolean },
): TestProfileTiming {
  const durations = runs
    .map(run => run.elapsedMs)
    .toSorted((left, right) => left - right)
  const middle = Math.floor(durations.length / 2)
  const timing: TestProfileTiming = {
    minMs: durations[0]!,
    medianMs:
      durations.length % 2
        ? durations[middle]!
        : (durations[middle - 1]! + durations[middle]!) / 2,
    maxMs: durations.at(-1)!,
    standardDeviationSamples: 0,
  }
  if (!options.profilingEnabled) {
    const comparable = runs
      .filter(run => run.exitCode === 0)
      .map(run => run.elapsedMs)
    timing.standardDeviationSamples = comparable.length
    if (comparable.length >= 2) {
      const mean =
        comparable.reduce((sum, value) => sum + value, 0) / comparable.length
      timing.standardDeviationMs = Math.sqrt(
        comparable.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
          (comparable.length - 1),
      )
    }
  }
  return timing
}

interface CpuProfileNode {
  id: number
  callFrame: { functionName: string; url: string; lineNumber: number }
}

interface CpuProfileData {
  nodes: CpuProfileNode[]
  samples: number[]
  timeDeltas: number[]
  startTime: number
  endTime: number
}

function readCpuProfileData(file: string): CpuProfileData {
  const profile = JSON.parse(readFileSync(file, 'utf8')) as CpuProfileData
  if (
    !profile ||
    !Array.isArray(profile.nodes) ||
    !Array.isArray(profile.samples) ||
    profile.samples.length === 0 ||
    !Array.isArray(profile.timeDeltas) ||
    profile.timeDeltas.length !== profile.samples.length ||
    !Number.isFinite(profile.startTime) ||
    !Number.isFinite(profile.endTime) ||
    profile.endTime < profile.startTime
  ) {
    throw new Error(
      `Invalid CPU profile: ${file}. Expected V8 nodes, samples, matching time deltas, and duration.`,
    )
  }
  return profile
}

function collectCpuProfileFrames(profile: CpuProfileData, file: string) {
  const nodes = new Map<number, TestProfileHotspot>()
  const frames = new Map<string, TestProfileHotspot>()
  const testFiles = new Set<string>()
  let vitestWorker = false
  let vitestRunner = false
  for (const node of profile.nodes) {
    const frame = node.callFrame
    if (
      !Number.isSafeInteger(node.id) ||
      !frame ||
      typeof frame.url !== 'string' ||
      typeof frame.functionName !== 'string' ||
      !Number.isInteger(frame.lineNumber)
    ) {
      throw new Error(
        `Invalid CPU profile node in ${file}. Expected an integer ID and a V8 call frame.`,
      )
    }
    const url = frame.url
    const normalizedUrl = normalizePath(url)
    if (/\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(normalizedUrl)) {
      testFiles.add(url)
    }
    // Match Vitest worker entry modules and worker-only initialization chunks.
    vitestWorker ||=
      /\/vitest\/dist\/(?:workers\/|worker\.js$|chunks\/init-(?:forks|threads)\.)/u.test(
        normalizedUrl,
      )
    // Async test execution can outlive sampled worker initialization frames.
    vitestRunner ||= /\/vitest\/dist\/chunks\/run\./u.test(normalizedUrl)
    const key = JSON.stringify([frame.functionName, url, frame.lineNumber])
    let hotspot = frames.get(key)
    if (!hotspot) {
      hotspot = {
        functionName: frame.functionName || '(anonymous)',
        url,
        line: frame.lineNumber + 1,
        samples: 0,
        sampledMs: 0,
        samplePercent: 0,
      }
      frames.set(key, hotspot)
    }
    nodes.set(node.id, hotspot)
  }
  return {
    nodes,
    frames,
    testFiles,
    vitestWorker: vitestWorker || (vitestRunner && testFiles.size > 0),
  }
}

function sumCpuProfileSamples(
  profile: CpuProfileData,
  nodes: Map<number, TestProfileHotspot>,
  file: string,
): {
  sampledMs: number
  unattributedMs: number
  negativeDeltaCount: number
  reorderedSampleCount: number
} {
  const samples: Array<{
    hotspot: TestProfileHotspot
    time: number
    index: number
  }> = []
  let time = profile.startTime
  let negativeDeltaCount = 0
  for (let index = 0; index < profile.samples.length; index += 1) {
    const hotspot = nodes.get(profile.samples[index]!)
    const delta = profile.timeDeltas[index]!
    if (!hotspot || !Number.isFinite(delta)) {
      throw new Error(
        `Invalid CPU sample in ${file}. Expected a known node and a finite time delta.`,
      )
    }
    time += delta
    if (
      !Number.isFinite(time) ||
      time < profile.startTime ||
      time > profile.endTime
    ) {
      throw new Error(
        `Invalid CPU sample timestamp in ${file}. Expected a timestamp within the profile interval.`,
      )
    }
    negativeDeltaCount += Number(delta < 0)
    samples.push({ hotspot, time, index })
  }
  // V8 can emit out-of-order timestamps. Sort sample/timestamp pairs as DevTools does.
  const ordered = samples.toSorted((left, right) => left.time - right.time)
  let sampledMs = 0
  let reorderedSampleCount = 0
  for (let index = 0, { length } = ordered; index < length; index += 1) {
    const sample = ordered[index]!
    const end = ordered[index + 1]?.time ?? profile.endTime
    const durationMs = (end - sample.time) / 1000
    sample.hotspot.samples += 1
    sample.hotspot.sampledMs += durationMs
    sampledMs += durationMs
    reorderedSampleCount += Number(sample.index !== index)
  }
  return {
    sampledMs,
    unattributedMs: (ordered[0]!.time - profile.startTime) / 1000,
    negativeDeltaCount,
    reorderedSampleCount,
  }
}

export function readTestCpuProfile(file: string): TestCpuProfile {
  const profile = readCpuProfileData(file)
  const { nodes, frames, testFiles, vitestWorker } = collectCpuProfileFrames(
    profile,
    file,
  )
  const timing = sumCpuProfileSamples(profile, nodes, file)
  // Node filenames carry date, time, process ID, thread ID, and sequence.
  const identity = /^CPU\.\d{8}\.\d{6}\.(\d+)\.(\d+)\.\d+\.cpuprofile$/u.exec(
    path.basename(file),
  )
  const threadId = identity ? Number(identity[2]) : undefined
  const hotspots = [...frames.values()].filter(hotspot => hotspot.samples > 0)
  for (let index = 0, { length } = hotspots; index < length; index += 1) {
    const hotspot = hotspots[index]!
    hotspot.samplePercent =
      timing.sampledMs > 0 ? (hotspot.sampledMs / timing.sampledMs) * 100 : 0
  }
  return {
    file,
    processId: identity ? Number(identity[1]) : undefined,
    threadId,
    durationMs: (profile.endTime - profile.startTime) / 1000,
    ...timing,
    workerEvidence: (threadId !== undefined && threadId > 0) || vitestWorker,
    vitestWorkerEvidence: vitestWorker,
    testFiles: [...testFiles].toSorted(),
    hotspots: hotspots
      .toSorted((left, right) => right.sampledMs - left.sampledMs)
      .slice(0, 20),
  }
}
