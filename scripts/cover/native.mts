// max-file-lines: cli-orchestrator: cohesive native strict coverage mirror runner and report publisher.
import {
  cpSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isMainModule, runMain } from '../cli/run-main.mts'
import type { ScriptMeta } from '../cli/run-main.mts'
import {
  attributeNativeObservations,
  compareProvider,
  convertNativeCoverage,
  coverageTotals,
  hashSource,
  mergeNativeCoverage,
  passingTapTestNames,
  providerCompatibility,
  providerLocationDifferences,
  scopedRawReports,
} from './native-attribution.mts'
import {
  createStrictCoverageMirror,
  neutralizeCoverageDirectives,
  restoreCoveragePaths,
} from './strict.mts'

export {
  attributeNativeObservations,
  compareProvider,
  convertNativeCoverage,
  coverageTotals,
  mergeNativeCoverage,
  passingTapTestNames,
  providerLocationDifferences,
  scopedRawReports,
}

export const nativeScope = [
  'src/**/*.{mjs,mts}',
  'scripts/**/*.{mjs,mts}',
  '.vowen/scripts/**/*.mts',
  'bin/*.mts',
  'packages/pasta/src/**/*.mts',
  'packages/pasta/src/*.{mts,cjs}',
  'packages/pasta/rolldown/plugins/*.mts',
  'packages/prim/src/*.mts',
]

export const nativeCoveragePrefixes = ['src', 'scripts', '.vowen/scripts']

// ATA emits generic validator branches that this schema never uses. Its
// generated output is checked against ATA's runtime instead of counted as
// authored Vowen source coverage.
const GENERATED_COVERAGE_FILES = new Set(['src/vowen/config.validator.mts'])
const GENERATED_VALIDATION_METADATA = {
  src: {
    excludedFromAuthoredLineCoverage: ['src/vowen/config.validator.mts'],
    verifiedBy: 'test/vowen/config-validator.test.mts',
  },
}

function filesIn(root, directory, extensions, recursive = false) {
  if (!existsSync(path.join(root, directory))) {
    return []
  }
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

export function nativeCoverageFiles(root, scope = 'all') {
  if (scope === 'src') {
    return filesIn(root, 'src', ['.mjs', '.mts'], true)
      .filter(file => !GENERATED_COVERAGE_FILES.has(file))
      .toSorted()
  }
  if (scope === 'scripts') {
    return filesIn(root, 'scripts', ['.mjs', '.mts'], true).toSorted()
  }
  if (scope === 'dotvowen') {
    return filesIn(root, '.vowen/scripts', ['.mts'], true).toSorted()
  }
  return [
    ...filesIn(root, 'src', ['.mjs', '.mts'], true),
    ...filesIn(root, 'scripts', ['.mjs', '.mts'], true),
    ...filesIn(root, '.vowen/scripts', ['.mts'], true),
    ...filesIn(root, 'bin', ['.mjs', '.mts']),
    ...filesIn(root, 'packages/pasta/src', ['.mjs', '.mts', '.cjs'], true),
    ...filesIn(root, 'packages/pasta/rolldown/plugins', ['.mjs', '.mts']),
    ...filesIn(root, 'packages/prim/src', ['.mts']),
  ]
    .filter(file => !GENERATED_COVERAGE_FILES.has(file))
    .toSorted()
}

const nativeTestDirectories = [
  'test/vowen',
  'test/generated',
  'test/src/vowen',
  'test/scripts',
  'test/packages/check/repo',
  'test/packages/check/coverage',
  'test/packages/pasta/src',
  'test/packages/ship/github/workflows',
  'test/template/base/universal/.git-hooks/shared/followup',
]

export function nativeTestFiles(root, scope = 'all') {
  if (scope === 'dotvowen') {
    return [...nativeTestDirectories, 'test/.vowen/scripts']
      .flatMap(directory =>
        filesIn(root, directory, ['.mts'], true).filter(file =>
          file.endsWith('.test.mts'),
        ),
      )
      .filter(file => {
        const source = readFileSync(path.join(root, file), 'utf8')
        return (
          source.includes('.vowen/scripts/') &&
          /\.vowen\/scripts\/[^'"\s]+\.mts/u.test(source) &&
          (!source.includes('vitest') || !/from\s*['"]vitest['"]/u.test(source))
        )
      })
      .toSorted()
  }
  if (scope === 'scripts') {
    return nativeTestDirectories
      .flatMap(directory =>
        filesIn(root, directory, ['.mts'], true).filter(file =>
          file.endsWith('.test.mts'),
        ),
      )
      .filter(file => {
        if (file.startsWith('test/scripts/')) {
          return true
        }
        const source = readFileSync(path.join(root, file), 'utf8')
        return (
          source.includes('scripts/') &&
          /(?:^|\/)scripts\/[^'"\s]+\.(?:mjs|mts)(?:['"\s]|$)/u.test(source)
        )
      })
      .toSorted()
  }
  const directories = nativeTestDirectories
  const tests = directories.flatMap(directory =>
    filesIn(root, directory, ['.mts'], true).filter(file =>
      file.endsWith('.test.mts'),
    ),
  )
  if (scope !== 'src') {
    return tests
  }
  return tests
    .filter(file => {
      if (file.startsWith('test/src/vowen/')) {
        return true
      }
      const source = readFileSync(path.join(root, file), 'utf8')
      return (
        source.includes('src/') &&
        /(?:^|\/)src\/[^'"\s]+\.(?:mjs|mts)(?:['"\s]|$)/u.test(source)
      )
    })
    .toSorted()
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

export function readReports(root, directory) {
  return filesIn(root, directory, ['.json']).map(file =>
    JSON.parse(readFileSync(path.join(root, file), 'utf8')),
  )
}

function writeReport(destination, name, value) {
  writeFileSync(path.join(destination, name), JSON.stringify(value) + '\n')
}

export function writeObserverReports(destination, reports) {
  const filename = path.join(destination, 'observer-raw.json')
  const descriptor = openSync(filename, 'w')
  try {
    writeSync(descriptor, '{"reports":[\n')
    for (let index = 0, { length } = reports; index < length; index += 1) {
      if (index) {
        writeSync(descriptor, ',\n')
      }
      writeSync(descriptor, JSON.stringify(reports[index]))
    }
    writeSync(descriptor, '\n]}\n')
  } finally {
    closeSync(descriptor)
  }
}

export function executeSuite(
  mirror,
  tests,
  destination,
  label,
  environment,
  testNamePattern,
) {
  if (testNamePattern !== undefined && typeof testNamePattern !== 'string') {
    throw new Error('Test name pattern must be a string')
  }
  const result = spawnSync(
    process.execPath,
    [
      '--experimental-ffi',
      '--test',
      '--test-concurrency=2',
      '--test-reporter=tap',
      ...(testNamePattern ? ['--test-name-pattern', testNamePattern] : []),
      ...tests,
    ],
    {
      cwd: mirror,
      encoding: 'utf8',
      timeout: 900_000,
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

function snapshotVersions(root, directories) {
  return directories
    .flatMap(directory => filesIn(root, directory, undefined, true))
    .map(file => ({
      file,
      sha256: hashSource(readFileSync(path.join(root, file))),
    }))
}

export function assertFreshFileLists(root, files, tests, scope = 'all') {
  if (nativeCoverageFiles(root, scope).join('\0') !== files.join('\0')) {
    throw new Error('Authored coverage file list changed during collection')
  }
  const currentTests = nativeTestFiles(root, scope)
  if (currentTests.join('\0') !== tests.join('\0')) {
    throw new Error('Native test file list changed during collection')
  }
}

export function publishReport(staging, destination) {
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

function validateNativeCoverageOptions(scope, testNamePattern) {
  if (!['all', 'scripts', 'src', 'dotvowen'].includes(scope)) {
    throw new Error(`Unsupported native coverage scope: ${scope}`)
  }
  if (testNamePattern !== undefined) {
    if (typeof testNamePattern !== 'string' || testNamePattern.length === 0) {
      throw new Error(
        'Focused native coverage requires a non-empty test name pattern',
      )
    }
    try {
      RegExp(testNamePattern)
    } catch (error) {
      throw new Error('Invalid test name pattern', { cause: error })
    }
  }
}

function nativeCoverageReportDirectory(root, scope, outputDirectory) {
  if (outputDirectory) {
    return path.resolve(outputDirectory)
  }
  const reportName = {
    all: 'native-strict-execution-coverage',
    scripts: 'native-scripts-execution-coverage',
    src: 'native-src-execution-coverage',
    dotvowen: 'native-dotvowen-execution-coverage',
  }[scope]
  return path.join(root, 'docs/audit', reportName)
}

function assertFocusedCoverageSelection(testNamePattern, destination) {
  if (!testNamePattern) {
    return
  }
  const nativePassed = passingTapTestNames(
    readFileSync(path.join(destination, 'tests.tap'), 'utf8'),
  )
  const observerPassed = passingTapTestNames(
    readFileSync(path.join(destination, 'observer-tests.tap'), 'utf8'),
  )
  if (!nativePassed.length) {
    throw new Error('Focused test name pattern matched no passing tests')
  }
  if (JSON.stringify(nativePassed) !== JSON.stringify(observerPassed)) {
    throw new Error('Focused native and observer test selections differ')
  }
}

export async function runNativeCoverage(
  root,
  { scope = 'all', testNamePattern, outputDirectory } = {},
) {
  validateNativeCoverageOptions(scope, testNamePattern)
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
  const reportDirectory = nativeCoverageReportDirectory(
    root,
    scope,
    outputDirectory,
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
      '.config',
      '.vowen',
      'src',
      'bin',
      'catalog',
      'packages',
      'scripts',
      'test',
      'template',
      'vendor',
      'bundles',
    ]
    for (const directory of snapshotDirectories) {
      const source = path.join(root, directory)
      if (existsSync(source)) {
        cpSync(source, path.join(mirror, directory), { recursive: true })
      }
    }
    cpSync(path.join(root, 'dist'), path.join(mirror, 'dist'), {
      recursive: true,
    })
    // Distribution builds copy the repository license into their output.
    // Keep the isolated mirror complete for integration tests that exercise
    // that real build path.
    cpSync(path.join(root, 'LICENSE'), path.join(mirror, 'LICENSE'))
    // Some repository tests exercise package entry points and the pinned runtime
    // file directly. Keep those inputs in the isolated test mirror as well.
    cpSync(path.join(root, '.node-version'), path.join(mirror, '.node-version'))
    const workspaceManifest = path.join(root, 'pnpm-workspace.yaml')
    if (existsSync(workspaceManifest)) {
      cpSync(workspaceManifest, path.join(mirror, 'pnpm-workspace.yaml'))
    }
    symlinkSync(
      path.join(root, 'node_modules'),
      path.join(mirror, 'node_modules'),
    )
    const neutralized = await createStrictCoverageMirror(
      root,
      mirror,
      process.env.VOWEN_ROLLDOWN_MODULE,
      [
        'src',
        'scripts',
        '.vowen/scripts',
        'bin',
        'packages/pasta/src',
        'packages/pasta/rolldown/plugins',
        'packages/prim/src',
      ],
    )
    for (const file of ['package.json', '.oxfmtrc.json', '.oxlintrc.json']) {
      cpSync(path.join(root, file), path.join(mirror, file))
    }
    const tests = nativeTestFiles(mirror, scope)
    const rawDirectory = path.join(temporary, 'raw')
    const files = nativeCoverageFiles(mirror, scope)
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
    const nativeExitCode = executeSuite(
      mirror,
      tests,
      destination,
      'tests',
      {
        ...process.env,
        NODE_V8_COVERAGE: rawDirectory,
      },
      testNamePattern,
    )
    checkpoint('nativeTestsMs')
    const rawReports = readReports(temporary, 'raw')
    // Collect copies in a second execution: taking inspector coverage must not
    // reset counters used by the independent NODE_V8_COVERAGE collection.
    const observerDirectory = path.join(temporary, 'observed')
    const observer = pathToFileURL(
      path.join(mirror, 'scripts/quality/native-observer.mts'),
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
      testNamePattern,
    )
    assertFocusedCoverageSelection(testNamePattern, destination)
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
    const compatibility = testNamePattern
      ? { focusedTestNamePattern: testNamePattern, skipped: true }
      : providerCompatibility(
          root,
          mirror,
          converted.coverage,
          sourceVersions,
          tools,
        )
    assertFreshNativeSources(root, sourceVersions)
    assertFreshNativeSources(root, testVersions)
    assertFreshFileLists(root, files, tests, scope)
    checkpoint('compatibilityAndFreshnessMs')
    writeReport(destination, 'native-raw.json', {
      note: 'Original V8 entries filtered to the explicit authored file scope; counters and offsets are unchanged.',
      reports: scopedRawReports(mirror, files, rawReports),
    })
    writeObserverReports(destination, observations)
    writeReport(destination, 'copy-attribution.json', attribution.evidence)
    writeReport(destination, 'source-versions.json', sourceVersions)
    writeReport(destination, 'snapshot-versions.json', versions)
    writeReport(destination, 'provider-compatibility.json', compatibility)
    for (const [name, value] of [
      ['direct-coverage-final.json', direct.coverage],
      ['direct-coverage-summary.json', direct.summary],
      ['copy-coverage-final.json', copied.coverage],
      ['copy-coverage-summary.json', copied.summary],
    ]) {
      writeReport(destination, name, restoreCoveragePaths(value, mirror, root))
    }
    const restoredCoverage = restoreCoveragePaths(
      converted.coverage,
      mirror,
      root,
    )
    const coveragePrefixes =
      scope === 'scripts'
        ? ['scripts']
        : scope === 'src'
          ? ['src']
          : scope === 'dotvowen'
            ? ['.vowen/scripts']
            : nativeCoveragePrefixes
    for (const prefix of coveragePrefixes) {
      const categoryDirectory = path.join(destination, prefix)
      mkdirSync(categoryDirectory, { recursive: true })
      const categoryFiles = files.filter(file => file.startsWith(prefix + '/'))
      const coverage = Object.fromEntries(
        Object.entries(restoredCoverage).filter(([filename]) =>
          path
            .relative(root, filename)
            .replaceAll(path.sep, '/')
            .startsWith(prefix + '/'),
        ),
      )
      const categoryMap = tools.createCoverageMap(coverage)
      writeReport(categoryDirectory, 'coverage-final.json', coverage)
      writeReport(categoryDirectory, 'coverage-summary.json', {
        total: categoryMap.getCoverageSummary().toJSON(),
      })
      writeReport(
        categoryDirectory,
        'source-versions.json',
        sourceVersions.filter(({ file }) => file.startsWith(prefix + '/')),
      )
      writeReport(categoryDirectory, 'scope.json', {
        scope: [prefix + '/**/*.{mjs,mts}'],
        files: categoryFiles,
        generatedValidation: GENERATED_VALIDATION_METADATA[prefix],
        total: categoryMap.getCoverageSummary().toJSON(),
      })
    }
    checkpoint('writeReportsMs')
    const testExitCode = nativeExitCode || observerExitCode
    const evidence = {
      snapshotStartedAt,
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      timings,
      timingMethod:
        'Wall-clock milliseconds per phase; final scope write and publication rename are excluded.',
      executionRoot: mirror,
      sourceRoot: root,
      tests,
      ...(testNamePattern && { focusedTestNamePattern: testNamePattern }),
      focused: Boolean(testNamePattern),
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
      snapshotVersions: 'snapshot-versions.json',
      fixtureInputs: [
        {
          directory: 'bundles',
          purpose:
            'Pinned Jouet descriptor for dry-run and pre-download validation tests; outside the measured source denominator.',
        },
      ],
      providerCompatibility: 'provider-compatibility.json',
      wholeProjectComplete: false,
      limitations: [
        'The source and scripts reports cover only their explicit authored directories; other catalog and template families require separate reports.',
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
      path.join(destination, 'run.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    )
    publishReport(destination, reportDirectory)
    console.log(
      JSON.stringify(
        {
          testExitCode,
          timings,
          verifiedCopyScripts: evidence.verifiedCopyScripts,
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

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run strict native V8 execution coverage across src, scripts, and .vowen/scripts mirrors',
  help: 'Usage: node scripts/cover/native.mts [--scripts-only|--src-only] [--json]',
  json: 'native',
  intents: ['run strict native coverage', 'measure native execution coverage'],
}

if (isMainModule(import.meta.url)) {
  runMain(async () => {
    const root = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../..',
    )
    return await runNativeCoverage(root, {
      scope: process.argv.includes('--scripts-only')
        ? 'scripts'
        : process.argv.includes('--src-only')
          ? 'src'
          : 'all',
    })
  }, SCRIPT_META)
}
