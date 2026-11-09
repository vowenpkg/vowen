import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  createStrictCoverageMirror,
  neutralizeCoverageDirectives,
  restoreCoveragePaths,
} from './strict-coverage.mjs'

export const nativeScope = [
  'src/vowen/**/*.mjs',
  'bin/*.mjs',
  'catalog/utilities/**/*.mjs',
  'catalog/utilities/*.{mjs,cjs}',
  'catalog/rolldown/plugins/*.mjs',
  'catalog/cli/prim/src/*.mts',
]

function filesIn(root, directory, extensions, recursive = false) {
  const files = []
  for (const entry of readdirSync(path.join(root, directory), {
    withFileTypes: true,
  })) {
    const relative = path.join(directory, entry.name)
    if (entry.isDirectory() && recursive) {
      files.push(...filesIn(root, relative, extensions, true))
    } else if (
      entry.isFile() &&
      (!extensions || extensions.includes(path.extname(entry.name)))
    ) {
      files.push(relative)
    }
  }
  return files.toSorted()
}

export function nativeCoverageFiles(root) {
  return [
    ...filesIn(root, 'src/vowen', ['.mjs'], true),
    ...filesIn(root, 'bin', ['.mjs']),
    ...filesIn(root, 'catalog/utilities', ['.mjs', '.cjs'], true),
    ...filesIn(root, 'catalog/rolldown/plugins', ['.mjs']),
    ...filesIn(root, 'catalog/cli/prim/src', ['.mts']),
  ].toSorted()
}

export async function nativeCoverageTools(runtime, vitest) {
  if (!runtime || !vitest) {
    throw new Error('Set VOWEN_ROLLDOWN_MODULE and VOWEN_VITEST_DIR')
  }
  const require = createRequire(import.meta.url)
  const [{ convert }, { parseSync }] = await Promise.all([
    import(pathToFileURL(require.resolve('ast-v8-to-istanbul'))),
    import(new URL('./utils-index.mjs', pathToFileURL(runtime))),
  ])
  return {
    convert,
    parseSync,
    createCoverageMap: require('istanbul-lib-coverage').createCoverageMap,
  }
}

function hashSource(source) {
  return createHash('sha256').update(source).digest('hex')
}

function authoredSources(root, files) {
  return files.map(relative => {
    const filename = path.join(root, relative)
    const original = readFileSync(filename, 'utf8')
    const typescript = filename.endsWith('.mts')
    const code = typescript
      ? stripTypeScriptTypes(original, { mode: 'strip' })
      : original
    return { relative, filename, original, code, typescript }
  })
}

function matchedSource(source, loaded) {
  if (!source.typescript) {
    return loaded.source === source.code ? 'exact-javascript-bytes' : undefined
  }
  // Reproduce Node's transform with this particular loaded URL. Only its
  // appended, nonexecutable sourceURL comment may differ from the original.
  const expected = source.code + '\n\n//# sourceURL=' + loaded.url
  if (loaded.source !== expected) {
    return undefined
  }
  if (
    loaded.source !==
    stripTypeScriptTypes(source.original, {
      mode: 'strip',
      sourceUrl: loaded.url,
    })
  ) {
    throw new Error('Node TypeScript sourceURL normalization changed')
  }
  return 'node-typescript-strip-and-source-url'
}

function normalizedFunctions(coverage, loaded, source) {
  const canonicalLength = source.typescript
    ? stripTypeScriptTypes(source.original, {
        mode: 'strip',
        sourceUrl: pathToFileURL(source.filename).href,
      }).length
    : source.code.length
  return coverage.functions.map(fn => ({
    ...fn,
    ranges: fn.ranges.map(range => {
      if (
        range.startOffset < 0 ||
        range.startOffset > source.code.length ||
        range.endOffset < range.startOffset ||
        range.endOffset > loaded.source.length ||
        (range.endOffset > source.code.length &&
          range.endOffset !== loaded.source.length)
      ) {
        throw new Error(
          'Observed coverage source offset mismatch: ' + loaded.url,
        )
      }
      return {
        ...range,
        endOffset:
          range.endOffset === loaded.source.length
            ? canonicalLength
            : range.endOffset,
      }
    }),
  }))
}

export function attributeNativeObservations(root, files, observations) {
  const sources = authoredSources(root, files)
  const accepted = []
  const rejected = []
  const skipped = []
  const reports = []
  const copyReports = []
  for (const observation of observations) {
    const processIdentity = {
      pid: observation.pid,
      threadId: observation.threadId,
    }
    if (observation.skipped) {
      skipped.push({ ...processIdentity, reason: observation.skipped })
      continue
    }
    if (observation.errors?.length) {
      throw new Error(
        'Inspector observer failed: ' + JSON.stringify(observation.errors),
      )
    }
    const loadedSources = new Map(
      observation.sources.map(source => [source.scriptId, source]),
    )
    const result = []
    const copies = []
    for (const coverage of observation.result) {
      const loaded = loadedSources.get(coverage.scriptId)
      if (!loaded || loaded.url !== coverage.url) {
        throw new Error(
          'Inspector coverage has no matching loaded source: ' +
            coverage.scriptId,
        )
      }
      const identity = {
        ...processIdentity,
        scriptId: coverage.scriptId,
        loadedURL: loaded.url,
        loadedHash: hashSource(loaded.source),
      }
      const matches = sources.flatMap(source => {
        const method = matchedSource(source, loaded)
        return method ? [{ source, method }] : []
      })
      const direct = matches.find(
        match => match.source.filename === fileURLToPath(loaded.url),
      )
      const match = direct ?? (matches.length === 1 ? matches[0] : undefined)
      if (!match) {
        rejected.push({
          ...identity,
          reason: matches.length
            ? 'ambiguous-identical-sources'
            : 'no-byte-identical-authored-source',
        })
        continue
      }
      const { source, method } = match
      const attributed = {
        ...coverage,
        url: pathToFileURL(source.filename).href,
        functions: normalizedFunctions(coverage, loaded, source),
      }
      const copy = source.filename !== fileURLToPath(loaded.url)
      result.push(attributed)
      if (copy) {
        copies.push(attributed)
      }
      accepted.push({
        ...identity,
        sourceFile: source.relative,
        sourceHash: hashSource(source.original),
        strippedHash: hashSource(source.code),
        method,
        copy,
      })
    }
    reports.push({ result })
    copyReports.push({ result: copies })
  }
  return {
    reports,
    copyReports,
    evidence: {
      nodeVersion: process.versions.node,
      sourceHashKind:
        'SHA256 of strict mirror UTF-8 source; loadedHash covers the inspector-loaded code.',
      accepted,
      rejected,
      skipped,
    },
  }
}

export function nativeSourceVersions(root, mirror, files, parseSync) {
  return files.map(file => {
    const original = readFileSync(path.join(root, file), 'utf8')
    const strict = readFileSync(path.join(mirror, file), 'utf8')
    if (
      strict !== neutralizeCoverageDirectives(original, file, parseSync).source
    ) {
      throw new Error(
        'Authored source changed while preparing coverage mirror: ' + file,
      )
    }
    return {
      file,
      sha256: hashSource(original),
      strictSha256: hashSource(strict),
    }
  })
}

export function assertFreshNativeSources(root, versions) {
  for (const version of versions) {
    if (
      hashSource(readFileSync(path.join(root, version.file), 'utf8')) !==
      version.sha256
    ) {
      throw new Error(
        'Authored source changed during coverage collection: ' + version.file,
      )
    }
  }
}

function readReports(root, directory) {
  return filesIn(root, directory, ['.json']).map(file =>
    JSON.parse(readFileSync(path.join(root, file), 'utf8')),
  )
}

function writeReport(destination, name, value) {
  writeFileSync(path.join(destination, name), JSON.stringify(value) + '\n')
}

function executeSuite(mirror, tests, destination, label, environment) {
  const result = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', ...tests],
    {
      cwd: mirror,
      encoding: 'utf8',
      timeout: 300_000,
      maxBuffer: 32 * 1024 * 1024,
      env: environment,
    },
  )
  writeFileSync(path.join(destination, label + '.tap'), result.stdout ?? '')
  writeFileSync(path.join(destination, label + '.stderr'), result.stderr ?? '')
  if (result.error) {
    throw result.error
  }
  return result.status ?? 1
}

function scopedRawReports(mirror, files, reports) {
  const included = new Set(files.map(file => path.join(mirror, file)))
  return reports.map(report => ({
    result: report.result.filter(
      script =>
        script.url.startsWith('file:') &&
        included.has(fileURLToPath(script.url)),
    ),
  }))
}

// Cache pristine parser output, then clone it for each conversion. The converter
// mutates nodes and marks logical expressions visited in module-level WeakSets.
// Reusing converted nodes would silently drop later recorded branch counts.
// Node's strip mode preserves positions, including UTF-16 character offsets.
export async function convertNativeCoverage(root, files, rawReports, tools) {
  const map = tools.createCoverageMap({})
  const sources = new Map()
  for (const relative of files) {
    const filename = path.join(root, relative)
    const original = readFileSync(filename, 'utf8')
    const code = filename.endsWith('.mts')
      ? stripTypeScriptTypes(original, {
          mode: 'strip',
          sourceUrl: pathToFileURL(filename).href,
        })
      : original
    const parsed = tools.parseSync(filename, code, { lang: 'js' })
    if (parsed.errors.length) {
      throw new Error('Cannot parse native coverage source: ' + relative)
    }
    const source = { code, ast: parsed.program }
    sources.set(filename, source)
    map.merge(
      await tools.convert({
        ...source,
        ast: structuredClone(source.ast),
        coverage: {
          url: pathToFileURL(filename).href,
          functions: [
            {
              functionName: '',
              ranges: [{ startOffset: 0, endOffset: code.length, count: 0 }],
              isBlockCoverage: true,
            },
          ],
        },
      }),
    )
  }
  const executed = new Set()
  let measuredScripts = 0
  for (const report of rawReports) {
    for (const coverage of report.result) {
      if (!coverage.url.startsWith('file:')) {
        continue
      }
      const filename = fileURLToPath(coverage.url)
      const source = sources.get(filename)
      if (!source) {
        continue
      }
      // Fail rather than silently credit a wrapper or mismatched source.
      if (
        coverage.functions.some(fn =>
          fn.ranges.some(range => range.endOffset > source.code.length),
        )
      ) {
        throw new Error('Native coverage source offset mismatch: ' + filename)
      }
      map.merge(
        await tools.convert({
          ...source,
          ast: structuredClone(source.ast),
          coverage,
        }),
      )
      executed.add(path.relative(root, filename))
      measuredScripts += 1
    }
  }
  return coverageResult(files, map, executed, measuredScripts)
}

function coverageResult(files, map, executed, measuredScripts) {
  const summary = { total: map.getCoverageSummary().toJSON() }
  const coverage = {}
  for (const filename of map.files().toSorted()) {
    const fileCoverage = map.fileCoverageFor(filename)
    coverage[filename] = fileCoverage.toJSON()
    summary[filename] = fileCoverage.toSummary().toJSON()
  }
  return {
    coverage,
    summary,
    executedFiles: [...executed].toSorted(),
    unexecutedFiles: files.filter(relative => !executed.has(relative)),
    measuredScripts,
  }
}

// These maps came from the same source snapshot and converter. Retain every
// original location and counter; a disagreement is an error, not a remapping.
export function mergeNativeCoverage(root, files, results, tools) {
  if (!results.length) {
    throw new Error('Native coverage merge requires converted inputs')
  }
  const map = tools.createCoverageMap({})
  const reference = results[0].coverage
  const executed = new Set()
  let measuredScripts = 0
  for (const result of results) {
    for (const file of files) {
      const filename = path.join(root, file)
      if (!reference[filename] || !result.coverage[filename]) {
        throw new Error('Native coverage merge is missing source: ' + file)
      }
      for (const metric of ['statementMap', 'fnMap', 'branchMap']) {
        if (
          JSON.stringify(result.coverage[filename]?.[metric]) !==
          JSON.stringify(reference[filename]?.[metric])
        ) {
          throw new Error(`Native coverage maps differ: ${file} ${metric}`)
        }
      }
    }
    // Istanbul can mutate the supplied data while merging. Keep direct and
    // copied evidence intact, including infinite end columns until serialization.
    map.merge(structuredClone(result.coverage))
    for (const file of result.executedFiles) {
      executed.add(file)
    }
    measuredScripts += result.measuredScripts
  }
  return coverageResult(files, map, executed, measuredScripts)
}

function snapshotVersions(root, directories) {
  return directories
    .flatMap(directory => filesIn(root, directory, undefined, true))
    .map(file => ({
      file,
      sha256: hashSource(readFileSync(path.join(root, file))),
    }))
}

function assertFreshFileLists(root, files, tests) {
  if (nativeCoverageFiles(root).join('\0') !== files.join('\0')) {
    throw new Error('Authored coverage file list changed during collection')
  }
  const currentTests = ['test/vowen', 'test/generated'].flatMap(directory =>
    filesIn(root, directory, ['.mts']).filter(file =>
      file.endsWith('.test.mts'),
    ),
  )
  if (currentTests.join('\0') !== tests.join('\0')) {
    throw new Error('Native test file list changed during collection')
  }
}

function publishReport(staging, destination) {
  const backup = destination + '.previous-' + randomUUID()
  const previous = existsSync(destination)
  if (previous) {
    renameSync(destination, backup)
  }
  try {
    renameSync(staging, destination)
  } catch (error) {
    if (previous) {
      renameSync(backup, destination)
    }
    throw error
  }
  if (previous) {
    rmSync(backup, { recursive: true, force: true })
  }
}

function providerLocationDifferences(native, provider) {
  const shared = Object.keys(native)
    .filter(file => provider[file])
    .toSorted()
  const differences = shared.flatMap(file =>
    ['statementMap', 'fnMap', 'branchMap'].flatMap(metric => {
      const left = Object.values(native[file][metric])
      const right = Object.values(provider[file][metric])
      const keys = values => new Set(values.map(value => JSON.stringify(value)))
      const leftKeys = keys(left)
      const rightKeys = keys(right)
      const nativeOnly = left.filter(
        value => !rightKeys.has(JSON.stringify(value)),
      )
      const providerOnly = right.filter(
        value => !leftKeys.has(JSON.stringify(value)),
      )
      return nativeOnly.length || providerOnly.length
        ? [{ file, metric, nativeOnly, providerOnly }]
        : []
    }),
  )
  return { sharedFiles: shared.length, differences }
}

function coverageTotals(tools, reports) {
  const map = tools.createCoverageMap({})
  for (const report of reports) {
    // Compare exactly the JSON artifacts consumed by the merger. In-memory
    // converter locations can use Infinity for line ends, serialized as null.
    map.merge(JSON.parse(JSON.stringify(report)))
  }
  const summary = map.getCoverageSummary().toJSON()
  return {
    files: map.files().length,
    ...Object.fromEntries(
      ['lines', 'statements', 'functions', 'branches'].map(metric => [
        metric,
        summary[metric].total,
      ]),
    ),
  }
}

function compareProvider(root, directory, native, versions, tools) {
  let provider
  let snapshot
  try {
    provider = JSON.parse(
      readFileSync(
        path.join(root, 'docs/audit', directory, 'coverage-final.json'),
        'utf8',
      ),
    )
    snapshot = JSON.parse(
      readFileSync(
        path.join(root, 'docs/audit', directory, 'source-snapshot.json'),
        'utf8',
      ),
    )
  } catch (error) {
    return { directory, status: 'unavailable', reason: error.message }
  }
  const shared = Object.keys(provider).filter(file => native[file])
  const staleSources = shared.filter(
    file =>
      snapshot[path.relative(root, file).split(path.sep).join('/')] !==
      versions.get(path.relative(root, file)),
  )
  const fresh = Object.fromEntries(
    shared
      .filter(file => !staleSources.includes(file))
      .map(file => [file, provider[file]]),
  )
  const comparison = providerLocationDifferences(native, fresh)
  const evidence = {
    directory,
    status: staleSources.length ? 'partial-stale-sources' : 'compared',
    staleSources,
    ...comparison,
  }
  if (!staleSources.length) {
    const previousScope = Object.fromEntries(
      Object.entries(native).filter(
        ([file]) =>
          !file.startsWith(path.join(root, 'catalog/utilities') + path.sep),
      ),
    )
    const before = coverageTotals(tools, [provider, previousScope])
    const after = coverageTotals(tools, [provider, native])
    return {
      ...evidence,
      previousUnion: before,
      expandedUnion: after,
      denominatorDelta: Object.fromEntries(
        Object.keys(before).map(metric => [
          metric,
          after[metric] - before[metric],
        ]),
      ),
    }
  }
  return evidence
}

function providerCompatibility(root, mirror, coverage, versions, tools) {
  const native = JSON.parse(
    JSON.stringify(restoreCoveragePaths(coverage, mirror, root)),
  )
  const hashes = new Map(
    versions.map(version => [version.file, version.sha256]),
  )
  return {
    policy:
      'Retain original native and Vitest source locations. No statements, functions or branches are collapsed or excluded to align providers.',
    peers: ['strict-execution-coverage', 'extra-strict-execution-coverage'].map(
      directory => compareProvider(root, directory, native, hashes, tools),
    ),
  }
}

export async function runNativeCoverage(root) {
  const snapshotStartedAt = new Date().toISOString()
  const timings = {}
  let phaseStarted = performance.now()
  const checkpoint = name => {
    const now = performance.now()
    timings[name] = now - phaseStarted
    phaseStarted = now
  }
  const tools = await nativeCoverageTools(
    process.env.VOWEN_ROLLDOWN_MODULE,
    process.env.VOWEN_VITEST_DIR,
  )
  const temporary = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-native-coverage-')),
  )
  const reportDirectory = path.join(
    root,
    'docs/audit/native-strict-execution-coverage',
  )
  mkdirSync(path.dirname(reportDirectory), { recursive: true })
  const destination = mkdtempSync(
    path.join(path.dirname(reportDirectory), '.native-coverage-report-'),
  )
  try {
    const mirror = path.join(temporary, 'source')
    // Copy runtime dependencies without parsing archived declaration files or
    // template syntax. Only sources in the measured denominator need rewriting.
    const snapshotDirectories = [
      'src',
      'bin',
      'catalog',
      'scripts',
      'test',
      'template',
      'vendor',
      'bundles',
    ]
    for (const directory of snapshotDirectories) {
      cpSync(path.join(root, directory), path.join(mirror, directory), {
        recursive: true,
      })
    }
    cpSync(path.join(root, 'dist'), path.join(mirror, 'dist'), {
      recursive: true,
    })
    symlinkSync(
      path.join(root, 'node_modules'),
      path.join(mirror, 'node_modules'),
    )
    const neutralized = await createStrictCoverageMirror(
      root,
      mirror,
      process.env.VOWEN_ROLLDOWN_MODULE,
      [
        'src/vowen',
        'bin',
        'catalog/utilities',
        'catalog/rolldown/plugins',
        'catalog/cli/prim/src',
      ],
    )
    for (const file of ['package.json', '.oxfmtrc.json']) {
      cpSync(path.join(root, file), path.join(mirror, file))
    }
    const tests = ['test/vowen', 'test/generated'].flatMap(directory =>
      filesIn(mirror, directory, ['.mts']).filter(file =>
        file.endsWith('.test.mts'),
      ),
    )
    const rawDirectory = path.join(temporary, 'raw')
    const files = nativeCoverageFiles(mirror)
    const sourceVersions = nativeSourceVersions(
      root,
      mirror,
      files,
      tools.parseSync,
    )
    const versions = snapshotVersions(mirror, snapshotDirectories)
    const testVersions = versions.filter(version =>
      tests.includes(version.file),
    )
    checkpoint('prepareMs')
    const nativeExitCode = executeSuite(mirror, tests, destination, 'tests', {
      ...process.env,
      NODE_V8_COVERAGE: rawDirectory,
    })
    checkpoint('nativeTestsMs')
    const rawReports = readReports(temporary, 'raw')
    // Collect copies in a second execution: taking inspector coverage must not
    // reset counters used by the independent NODE_V8_COVERAGE collection.
    const observerDirectory = path.join(temporary, 'observed')
    const observer = pathToFileURL(
      path.join(mirror, 'scripts/quality/native-observer.mjs'),
    ).href
    const environment = { ...process.env }
    // Node propagates its parent's coverage directory even through a custom
    // child environment unless the option is explicitly present and empty.
    environment.NODE_V8_COVERAGE = ''
    checkpoint('readNativeReportsMs')
    const observerExitCode = executeSuite(
      mirror,
      tests,
      destination,
      'observer-tests',
      {
        ...environment,
        NODE_OPTIONS: [environment.NODE_OPTIONS, '--import=' + observer]
          .filter(Boolean)
          .join(' '),
        VOWEN_NATIVE_OBSERVER_DIR: observerDirectory,
      },
    )
    checkpoint('observerTestsMs')
    const observations = readReports(temporary, 'observed')
    checkpoint('readObserverReportsMs')
    const attribution = attributeNativeObservations(mirror, files, observations)
    checkpoint('attributionMs')
    const direct = await convertNativeCoverage(mirror, files, rawReports, tools)
    checkpoint('directConversionMs')
    const copied = await convertNativeCoverage(
      mirror,
      files,
      attribution.copyReports,
      tools,
    )
    checkpoint('copyConversionMs')
    const converted = mergeNativeCoverage(
      mirror,
      files,
      [direct, copied],
      tools,
    )
    checkpoint('combineMapsMs')
    const compatibility = providerCompatibility(
      root,
      mirror,
      converted.coverage,
      sourceVersions,
      tools,
    )
    assertFreshNativeSources(root, sourceVersions)
    assertFreshNativeSources(root, testVersions)
    assertFreshFileLists(root, files, tests)
    checkpoint('compatibilityAndFreshnessMs')
    writeReport(destination, 'native-raw.json', {
      note: 'Original V8 entries filtered to the explicit authored file scope; counters and offsets are unchanged.',
      reports: scopedRawReports(mirror, files, rawReports),
    })
    writeReport(destination, 'observer-raw.json', observations)
    writeReport(destination, 'copy-attribution.json', attribution.evidence)
    writeReport(destination, 'source-versions.json', sourceVersions)
    writeReport(destination, 'snapshot-versions.json', versions)
    writeReport(destination, 'provider-compatibility.json', compatibility)
    for (const [name, value] of [
      ['direct-coverage-final.json', direct.coverage],
      ['direct-coverage-summary.json', direct.summary],
      ['copy-coverage-final.json', copied.coverage],
      ['copy-coverage-summary.json', copied.summary],
      ['coverage-final.json', converted.coverage],
      ['coverage-summary.json', converted.summary],
    ]) {
      writeReport(destination, name, restoreCoveragePaths(value, mirror, root))
    }
    checkpoint('writeReportsMs')
    const testExitCode = nativeExitCode || observerExitCode
    const evidence = {
      scope: nativeScope,
      snapshotStartedAt,
      timings,
      timingMethod:
        'Wall-clock milliseconds per phase; final scope write and publication rename are excluded.',
      executionRoot: mirror,
      sourceRoot: root,
      files,
      tests,
      testExitCode,
      nativeExitCode,
      observerExitCode,
      ignoredDirectivesHonored: false,
      neutralizedDirectives: neutralized,
      rawReports: rawReports.length,
      observerReports: observations.length,
      verifiedCopyScripts: attribution.evidence.accepted.filter(
        entry => entry.copy,
      ).length,
      sourceVersions: 'source-versions.json',
      snapshotVersions: 'snapshot-versions.json',
      fixtureInputs: [
        {
          directory: 'bundles',
          purpose:
            'Pinned Jouet descriptor for dry-run and pre-download validation tests; outside the measured source denominator.',
        },
      ],
      providerCompatibility: 'provider-compatibility.json',
      directTotal: direct.summary.total,
      copyTotal: copied.summary.total,
      measuredScripts: converted.measuredScripts,
      executedFiles: converted.executedFiles,
      unexecutedFiles: converted.unexecutedFiles,
      total: converted.summary.total,
      lineMetric:
        'Istanbul executable statement-start lines, not physical source lines.',
      wholeProjectComplete: false,
      limitations: [
        'Only the explicit authored core and imported utility scope is included; other catalog and template families require separate reports.',
        'Consumer copies count only when their inspector-loaded code exactly matches a unique authored source, with verified Node TypeScript stripping and sourceURL normalization where required.',
        'Mutated copies, ambiguous identical sources and scripts lacking matching inspector source are never credited by path alone.',
        'Child processes that replace their environment, skip preloads (including snapshot processes), or terminate without exit handlers may remain unmeasured.',
        'The inspector captures coverage in its exit handler; code executed by later exit handlers is not credited by that capture.',
        'Files containing only imports or exports have zero executable statements; Istanbul reports 100% for their empty denominator.',
        'V8 coverage can credit code after a thrown exception and cannot distinguish every default argument path.',
        'Native and Vitest statement locations can differ for the same source. Merging retains distinct locations; provider-compatibility.json records exact differences and denominator growth.',
        'Execution coverage does not establish semantic correctness, a fuzz generator for each method, or platform equivalence.',
      ],
    }
    writeFileSync(
      path.join(destination, 'scope.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    )
    publishReport(destination, reportDirectory)
    console.log(
      JSON.stringify(
        {
          testExitCode,
          timings,
          verifiedCopyScripts: evidence.verifiedCopyScripts,
          total: evidence.total,
        },
        null,
        2,
      ),
    )
    return testExitCode
  } finally {
    rmSync(temporary, { recursive: true, force: true })
    rmSync(destination, { recursive: true, force: true })
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..',
  )
  process.exitCode = await runNativeCoverage(root)
}
