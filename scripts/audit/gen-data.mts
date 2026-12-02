// max-file-lines: data-generator: cohesive audit report and data table generator.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const evidenceRoot = path.resolve(
  process.env.VOWEN_AUDIT_EVIDENCE_DIR || path.join(root, 'docs/audit'),
)
const evidenceJson = name =>
  JSON.parse(readFileSync(path.join(evidenceRoot, name), 'utf8'))
const runtime = process.env.VOWEN_ROLLDOWN_MODULE
if (!runtime) throw new Error('Set VOWEN_ROLLDOWN_MODULE')
const { parseAst } = await import(
  new URL('./parse-ast-index.mjs', pathToFileURL(runtime))
)
const read = p => readFileSync(path.join(root, p), 'utf8')
const json = p => JSON.parse(read(p))
const manifest = json('src/vowen/catalog/manifest.json')
const adaptations = json('upstream/patches/manifest.json').entries
const lifecycle = json('src/vowen/catalog/lifecycle.json')
const checks = evidenceJson('catalog-checks.json')
const upstream = evidenceJson('utilities-strict-results.json')
const extra = evidenceJson('extra-strict-results.json')
const localEvidence = readFileSync(
  path.join(evidenceRoot, 'vowen-tests.xml'),
  'utf8',
)
const localTests = (localEvidence.match(/<testcase\b/g) || []).length
if (/<failure\b|<error\b|<skipped\b/.test(localEvidence))
  throw new Error(
    'Local audit tests must pass without skips before publishing evidence',
  )
const inventory = json('test/config/pasta/unit.json')
const extraInventory = json('test/config/pasta/contracts.json')
const testsByModule = new Map()
for (const [results, prepared] of [
  [upstream, inventory],
  [extra, extraInventory],
])
  for (const suite of results.testResults) {
    const entry = prepared.selected.find(e => suite.name.endsWith(e.file))
    if (!entry) continue
    for (const module of entry.modules) {
      if (!testsByModule.has(module)) testsByModule.set(module, [])
      testsByModule.get(module).push({
        file: entry.file,
        status: suite.status,
        tests: suite.assertionResults.length,
        failed: suite.assertionResults.filter(t => t.status !== 'passed')
          .length,
        scope: entry.scope || entry.note || null,
      })
    }
  }
const entries = new Map(manifest.entries.map(e => [e.id, e]))
function closure(id, set = new Set()) {
  if (set.has(id)) return set
  set.add(id)
  for (const dep of entries.get(id)?.dependencies || []) closure(dep, set)
  return set
}
function walk(dir) {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(dir + '/' + e.name) : [dir + '/' + e.name],
  )
}
const briefs = {
  arrays: [
    'Core reuse',
    'Array helpers are core reusable tools: chunking, grouping and traversal save repeated implementation work. Keep native alternatives as context, not a reason to retire helpers. Hold only specific defective implementations, including the imported chunk size validation.',
  ],
  strings: [
    'Core reuse',
    'String helpers are core reusable tools. Preserve line endings, Unicode, BOM, escaping and whitespace contracts with examples and edge-case tests; convenience is a valid reason to keep a small helper.',
  ],
  objects: [
    'Promote selectively',
    'Safe key handling and object traversal can justify shared code. Generic mutation helpers need prototype-pollution and getter tests; one-line Object wrappers usually do not justify another abstraction.',
  ],
  paths: [
    'Core reuse',
    'Path helpers are a priority, especially Windows drive roots, UNC paths, separators, file URLs and case behavior. Keep them discoverable; distinguish lexical fixtures from real Windows filesystem evidence.',
  ],
  promises: [
    'Core reuse',
    'Promise helpers are core reusable tools for concurrency, retries, cancellation and cleanup. Hold the defective debouncer specifically; do not demote the whole category. Test rejection, ordering and resource lifetime.',
  ],
  env: [
    'Promote selectively',
    'Boolean parsing and explicit environment reads are useful. Async-local overrides and process-global rewiring bring state, runtime and snapshot assumptions; do not copy them for one flag.',
  ],
  fs: [
    'Core reuse',
    'Filesystem helpers are a priority for repository tooling. Keep caller-selected roots and explicit mutation behavior. Add Windows, symlink, permissions, atomicity and failure-recovery fixtures before claiming portability.',
  ],
  process: [
    'Core reuse',
    'Subprocess helpers are a priority: argument handling, output collection, cancellation, signals and exit status are useful shared contracts. Test POSIX and Windows executables and scripts; expose cwd and environment instead of embedding application policy.',
  ],
  node: [
    'Prefer native',
    'Most modules wrap Node built-ins for mocking or cross-runtime compatibility. Native node: imports are easier to read in ordinary Node-only contributions. Keep wrappers only when an actual testability or runtime boundary needs them.',
  ],
  primordials: [
    'Specialized',
    'Captured intrinsic references are useful in adversarial or tamper-sensitive code. They are not a default requirement for everyday repository scripts and can expand a tiny snippet into many modules.',
  ],
  ai: [
    'Specialized',
    'Agent detection and invocation contracts can be reusable. Routing, billing, roles and provider integrations encode application policy and age quickly. Keep the environment-only detector separate from orchestration.',
  ],
  archives: [
    'Specialized',
    'Format detection is a good candidate; extraction needs archive-traversal, symlink and decompression-limit tests. A successful import says nothing about extraction safety.',
  ],
  attestations: [
    'Specialized',
    'Verification logic is security-sensitive protocol code, not casual copy/paste material. Preserve complete trust policies, fixtures and negative tests; prefer a coherent versioned unit over cherry-picked functions.',
  ],
  cacache: [
    'Adapt and retain',
    'Retain direct content-addressed caching for API responses and reusable artifacts. The current adapter hard-codes a company cache root and lazily loads an external backend. Inject a directory/backend, preserve integrity semantics and distinguish cache misses from corruption or permission errors.',
  ],
  cache: [
    'Adapt and retain',
    'Retain persistent TTL caching and request coalescing for API workloads. createTtlCache already combines bounded memory, persistent storage and getOrFetch deduplication. Thread a caller-selected directory through every operation; test expiry, concurrent failures, isolation and process restarts.',
  ],
  cli: [
    'Specialized',
    'Entrypoint, exit and environment handling can help CLI projects. Do not carry origin-specific invocation policy or process-global hooks into unrelated contributions.',
  ],
  compression: [
    'Specialized',
    'Prefer node:zlib directly for a single operation. Keep wrappers that add a tested streaming, error or size-limit contract rather than renaming the built-in.',
  ],
  config: [
    'Specialized',
    'Merging configuration is useful only with clear array, precedence and prototype rules. Repository-specific policy belongs in a preset, not an allegedly universal utility.',
  ],
  constants: [
    'Prefer native',
    'Many constants are compatibility or ecosystem snapshots. Inline a stable literal when that is clearer; changing registry/provider lists need a freshness policy.',
  ],
  cover: [
    'Retain in archive',
    'Coverage-tool plumbing belongs to a build/test preset, not the general utility shelf.',
  ],
  crypto: [
    'Specialized',
    'Prefer Node crypto primitives. Only promote wrappers with algorithm, encoding, nonce and failure contracts covered by test vectors.',
  ],
  debug: [
    'Retain in archive',
    'Debug adapters couple consumers to logging conventions. Prefer a small injected callback or the project’s existing logger.',
  ],
  dlx: [
    'Adapt and retain',
    'Retain DLX as useful repository tooling. Local snippet delivery and optional package execution solve different tasks. installRoot and manifest path overrides exist, but cache, listing, detection and package-manager paths still use shared company roots. Inject one storage context throughout; separate provider-specific firewall policy.',
  ],
  eco: [
    'Specialized',
    'Ecosystem metadata and package-manager logic are useful for dependency tooling, not ordinary application contributions. Isolate network access, caches and package-manager-specific assumptions.',
  ],
  errors: [
    'Promote selectively',
    'Error normalization and cause handling are reusable. Avoid hiding useful error types or swallowing failures; test non-Error throws and aggregate causes.',
  ],
  events: [
    'Specialized',
    'Listener helpers need disposal, reentrancy and error propagation tests. Native EventTarget/EventEmitter is often sufficient.',
  ],
  exe: [
    'Retain in archive',
    'Smol-specific native bindings, executable images and runtime patches are not portable utilities. Retain the source for specialized builds and explicitly declare the required runtime.',
  ],
  external: [
    'Retain in archive',
    'Third-party wrappers preserve dependency coupling. Keep for consumers already using the corresponding dependency, not in the default dependency-free selection.',
  ],
  'external-tools': [
    'Retain in archive',
    'Installer manifests and asset naming encode tool versions and release conventions. They belong in reviewed tool-install presets with integrity policies.',
  ],
  git: [
    'Specialized',
    'Git helpers are useful to repository tooling, but require fixture repositories, worktree/submodule cases and hostile filename tests. Never infer that a successful checkout authorizes writes.',
  ],
  github: [
    'Specialized',
    'Provider-specific package/URL helpers can help. Network mutations, credentials and governance need a provider adapter and explicit permissions, not an invisible generic helper.',
  ],
  globs: [
    'Specialized',
    'Glob semantics differ between implementations and platforms. Do not substitute one matcher for another without compatibility fixtures.',
  ],
  hooks: [
    'Specialized',
    'Hook protocol and dispatcher helpers belong in explicit agent/Git hook recipes. They should not activate themselves when pasted.',
  ],
  'http-request': [
    'Specialized',
    'HTTP wrappers need retry, timeout, redirect, cancellation and credential-boundary tests. Pure error classification is easier to reuse than a whole network stack.',
  ],
  ipc: [
    'Retain in archive',
    'IPC protocols and sockets need multi-process fixtures and platform checks. Keep as specialized infrastructure.',
  ],
  json: [
    'Promote selectively',
    'JSON diagnostics and robust parsing can be useful. Native JSON.parse/stringify cover simple needs; preserve exact behavior for large numbers and malformed inputs.',
  ],
  links: [
    'Specialized',
    'Link behavior differs by filesystem and permissions. Keep with filesystem safety tests, not as a universal one-liner.',
  ],
  logger: [
    'Retain in archive',
    'A broad logging/theme/spinner graph is poor default copy/paste material. Use the receiving project’s logging interface or a tiny injected logger.',
  ],
  memo: [
    'Promote selectively',
    'Memoization is useful when key identity, cache lifetime and rejected promises are specified. Unbounded caches should not be defaults.',
  ],
  'native-messaging': [
    'Retain in archive',
    'Browser/native messaging protocol infrastructure is specialized; length bounds and malformed frames require adversarial fixtures.',
  ],
  oci: [
    'Specialized',
    'OCI transport, digests and registry authentication belong together as a reviewed feature. Do not lift only the happy path.',
  ],
  packages: [
    'Specialized',
    'Package names, advisories and manifest checks fit repository tooling. Separate pure parsing from network lookups and policy choices.',
  ],
  perf: [
    'Retain in archive',
    'Benchmark helpers are development tooling, not everyday runtime utilities. Measurement overhead and warm-up assumptions must be documented.',
  ],
  polyfills: [
    'Core reuse',
    'Iterator helpers remain valuable. Review each synchronous and asynchronous API against the receiving Node 24, 26 or 27 runtime and its minimum minor version. Prefer native implementations where API parity is verified, retaining compatible fallbacks and useful convenience methods. Runtime-major labels alone are not support evidence.',
  ],
  power: [
    'Retain in archive',
    'Power-state and platform integrations have limited use outside desktop/runtime tooling. Keep platform requirements visible.',
  ],
  regexps: [
    'Promote selectively',
    'Escaping and vetted patterns can reduce mistakes. Prefer native RegExp.escape on supported runtimes, and test Unicode and pathological input sizes for custom patterns.',
  ],
  releases: [
    'Specialized',
    'Release workflows combine network, signing and repository policy. Keep as complete recipes with failure/retry tests.',
  ],
  schema: [
    'Specialized',
    'Schema builders help configuration-heavy projects but often carry a validation framework. Separate data schemas from executable adapters.',
  ],
  secrets: [
    'Specialized',
    'Redaction needs false-negative and false-positive tests with synthetic fixtures. Regex matching is not a guarantee that all secrets were removed.',
  ],
  shell: [
    'Specialized',
    'Shell quoting requires explicit shell and platform contracts. Prefer argument arrays when spawning processes; POSIX quoting is not Windows cmd escaping.',
  ],
  sorts: [
    'Promote selectively',
    'Stable, locale and semantic-version ordering solve distinct problems. Keep those distinctions explicit; native sort plus a comparator is often enough.',
  ],
  spinner: [
    'Retain in archive',
    'Terminal presentation helpers add timers, TTY checks and snapshot hazards. Prefer a project’s existing UI; do not include spinner graphs in noninteractive hooks.',
  ],
  state: [
    'Specialized',
    'Global/shared state creates lifecycle coupling. Prefer caller-owned objects for pasted snippets.',
  ],
  stdio: [
    'Specialized',
    'Prompt and terminal helpers need noninteractive behavior, agent detection and stream tests. Avoid prompting automatically from utility imports.',
  ],
  streams: [
    'Specialized',
    'Stream wrappers need backpressure, abort, error and cleanup tests. Prefer native pipeline where possible.',
  ],
  temporal: [
    'Specialized',
    'Time helpers need explicit units, clocks and timezone behavior. Avoid retaining wrappers that only rename Date or timers.',
  ],
  term: [
    'Retain in archive',
    'ANSI/themes/terminal graphs are useful to terminal applications but low value in general repository scripts. Keep simple stripping separate from rendering.',
  ],
  url: [
    'Promote selectively',
    'URL edge cases are useful to centralize, but native URL is the baseline. Test escaping, credentials, ports, relative bases and protocol handling.',
  ],
  versions: [
    'Specialized',
    'Version comparisons and range algebra are different contracts. Do not replace semver range logic with simple string or numeric comparison.',
  ],
  words: [
    'Retain in archive',
    'Word lists and prose transformations are specialized content tooling. Keep them separate from repository mechanics.',
  ],
  yaml: [
    'Specialized',
    'YAML semantics are too broad for casual replacement. Use an established parser or a precisely bounded format and preserve round-trip fixtures.',
  ],
}
const findings = [
  {
    id: 'debounce-pending',
    severity: 'high',
    module: 'promises/debounce.mts',
    method: 'createDebouncer',
    title: 'Superseded debounced promises never settle',
    evidence:
      'The next request clears the old timer, but nothing rejects or resolves the old promise. A bounded reproduction observes the first request still pending after the second resolves.',
    recommendation:
      'Hold this utility and its function snippet. On supersession, reject the previous promise with a documented cancellation error, clear its timer, and test abort-before-start and abort-during-work.',
    test: 'test/vowen/audit-behavior.test.mts',
    confirmed: true,
  },
  {
    id: 'chunk-invalid',
    severity: 'medium',
    module: 'arrays/chunk.mts',
    method: 'arrayChunk',
    title: 'Invalid chunk sizes are accepted',
    evidence:
      'Only size <= 0 is rejected. NaN produces [[]] for a nonempty array; fractional and infinite values are also accepted. The separate adapted array-chunk snippet already checks positive safe integers.',
    recommendation:
      'Use the strict adapted snippet or add Number.isSafeInteger(size) && size > 0 to the utility contract. Test NaN, Infinity, fractions and oversized integers.',
    test: 'test/vowen/audit-behavior.test.mts',
    confirmed: true,
  },
  {
    id: 'define-computed',
    severity: 'high',
    module: 'rolldown/define-guarded',
    method: 'matchesChain',
    title: 'Guarded define can rewrite a dynamic property',
    evidence:
      'memberPropName returns an Identifier name without checking whether the member is computed. The helper reports that process.env[DEBUG] matches process.env.DEBUG.',
    recommendation:
      'Do not promote the template plugin. Require scope-aware reads, a computed-member check, shadowing tests, assignment/destructuring tests and source-map validation.',
    test: 'test/vowen/audit-behavior.test.mts',
    confirmed: true,
  },
  {
    id: 'empty-stub',
    severity: 'high',
    module: 'rolldown/bundle-stub',
    title: 'Template empty stubs can erase reachable behavior',
    evidence:
      'The template load hook returns module.exports = {} and moduleSideEffects: false solely from a path regex. It does not check whether the stub survives in the output.',
    recommendation:
      'Use the promoted unreachableModules plugin, which fails if its stub remains after tree shaking. An explicit source replacement needs its own runtime contract tests.',
    confirmed: true,
  },
  {
    id: 'conversion-regex',
    severity: 'low',
    module: 'catalog-importer',
    title: 'Resolved: importer uses AST-position edits',
    evidence:
      'Builtin require calls are converted by parser-provided positions; comments and string values remain unchanged. Default imports preserve builtin module identity. Value tests cover literal preservation and reject locally bound, assigned, dynamic and nonbuiltin require calls.',
    recommendation:
      'Keep the conversion behavior tests and review unsupported imports explicitly. Dependency closure alone still does not establish full API parity.',
    test: 'test/scripts/catalog/convert-source.test.mts',
    confirmed: true,
    resolved: true,
  },
  {
    id: 'host-only',
    severity: 'medium',
    module: 'portability',
    title: 'Host success is not cross-platform certification',
    evidence:
      'This audit ran on macOS arm64, Node 26.12.0. Windows drive paths can be covered by fixtures, but no Windows process, shell, filesystem or native launcher executed here.',
    recommendation:
      'Add Windows and Linux CI lanes before labeling platform-sensitive helpers portable.',
    confirmed: true,
  },
  {
    id: 'types-erased',
    severity: 'medium',
    module: 'codemods',
    title: 'Function insertion loses TypeScript type contracts',
    evidence:
      'The snippets are generated by erasing types and removing export keywords. Branded type guards and overload information do not travel with the pasted JavaScript.',
    recommendation:
      'Offer typed snippets separately. Test the inserted result in a fresh file and detect declaration collisions rather than treating an import-free module as a ready function.',
    confirmed: true,
  },
  {
    id: 'special-runtime',
    severity: 'medium',
    module: 'exe',
    title: 'Optional native paths are not proved by import smoke tests',
    evidence:
      'Smol helpers can import successfully because they defer native binding access until a function is invoked.',
    recommendation:
      'Keep them specialized; report the runtime requirement on the individual entry and require execution on that runtime.',
    confirmed: true,
  },
  {
    id: 'snapshot-rewrite',
    severity: 'medium',
    module: 'rolldown/lib-snapshot-fix',
    title: 'Snapshot workaround relies on exact emitted source shape',
    evidence:
      'The template lazily rewrites AsyncLocalStorage bindings with regular expressions and then rewrites matching member accesses. It has no source digest gate.',
    recommendation:
      'Use a reviewed hash-pinned source override only for a known version, or fix eager initialization upstream. Preserve full runtime and snapshot parity tests.',
    confirmed: true,
  },
  {
    id: 'engine-range',
    severity: 'medium',
    module: 'rolldown/engine-gate-fold',
    title: 'Engine folding is powerful but not a small portable snippet',
    evidence:
      'The template depends on semver range algebra, MagicString, Rolldown parsing and the Vowen logger. It also needs the target package’s engines.node.',
    recommendation:
      'Keep as reference until dependencies are injected or inlined and binding/interval/sourcemap regression suites travel with it. Do not replace interval algebra with a Node-major comparison.',
    confirmed: true,
  },
]
const modules = []
for (const file of walk('packages/pasta/codemods/source').filter(
  f => /\.(mts|mjs|cts|cjs|ts|js)$/.test(f) && !/\.d\.[cm]?ts$/.test(f),
)) {
  const source = read(file),
    relative = file.slice('packages/pasta/codemods/source/'.length),
    converted = relative.replace(/\.(mts|ts)$/, '.mts'),
    id = 'utility/' + converted.replace(/\.mts$/, '')
  let ast, error
  try {
    ast = parseAst(
      source,
      { lang: /\.(mts|cts|ts)$/.test(file) ? 'ts' : 'js' },
      file,
    )
  } catch (e) {
    error = e.message
  }
  const methods = []
  const imports = []
  function add(node, name, kind, exported) {
    if (!node || !name) return
    const leading = source.slice(0, node.start)
    const comment =
      leading
        .slice(leading.lastIndexOf('/**'))
        .match(/^\/\*\*([\s\S]*?)\*\/\s*(?:export\s+(?:default\s+)?)?$/)?.[1] ||
      ''
    const documentation = comment.replace(/^\s*\* ?/gm, '').trim()
    methods.push({
      name,
      kind,
      exported,
      line: source.slice(0, node.start).split('\n').length,
      signature: source
        .slice(
          node.start,
          node.body?.start ?? Math.min(node.end, node.start + 220),
        )
        .trim()
        .slice(0, 700),
      documentation,
      code: source.slice(node.start, Math.min(node.end, node.start + 9000)),
      truncated: node.end - node.start > 9000,
    })
  }
  for (const statement of ast?.body || []) {
    if (statement.source?.value)
      imports.push({
        source: statement.source.value,
        typeOnly:
          statement.importKind === 'type' || statement.exportKind === 'type',
      })
    const exported = statement.type.startsWith('Export')
    const node = exported ? statement.declaration : statement
    if (node?.type === 'FunctionDeclaration')
      add(node, node.id?.name || 'default', 'function', exported)
    else if (node?.type === 'ClassDeclaration') {
      for (const method of node.body.body)
        if (method.value?.type === 'FunctionExpression')
          add(
            method,
            `${node.id?.name || 'default'}.${method.key.name || method.key.value}`,
            'method',
            exported,
          )
    } else if (node?.type === 'VariableDeclaration')
      for (const d of node.declarations) {
        if (
          ['ArrowFunctionExpression', 'FunctionExpression'].includes(
            d.init?.type,
          )
        )
          add(d, d.id.name, 'function', exported)
        else if (exported && d.id?.name) add(d, d.id.name, 'binding', true)
      }
    if (statement.type === 'ExportNamedDeclaration' && !statement.declaration)
      for (const spec of statement.specifiers || [])
        methods.push({
          name: spec.exported.name || spec.exported.value,
          kind: 're-export',
          exported: true,
          line: source.slice(0, statement.start).split('\n').length,
          signature: source.slice(statement.start, statement.end),
          documentation:
            'Forwarded export; inspect the origin module for implementation and behavior tests.',
          code: source.slice(statement.start, statement.end),
        })
  }
  const category = relative.split('/')[0],
    entry = entries.get(id),
    dependencies = entry ? [...closure(id)].filter(x => x !== id) : []
  const importResult = checks.imports.find(x => x.id === id),
    suites = testsByModule.get(converted) || []
  const review = briefs[category] || [
    'Specialized',
    'Review the receiving project’s concrete use case before copying this implementation.',
  ]
  const ownFindings = findings.filter(
    f => f.module === converted && !f.resolved,
  )
  const testState = ownFindings.length
    ? 'Known defect'
    : suites.length
      ? 'Behavior suite passed'
      : importResult?.status === 'pass'
        ? 'Import checked'
        : 'Reference only'
  const storageCoupling =
    /getSocket(?:Cacache|Dlx)Dir|SOCKET_(?:HOME|DLX|CACHE)|~\/\.socket/.test(
      source,
    )
  const brandCoupling =
    /Socket(?: Inc| ecosystem| Firewall| shared cache)|@socketsecurity|firewall-api\.socket\.dev|getSocket|isInSocket/.test(
      source,
    )
  const functionFile =
    'packages/pasta/codemods/functions/' + converted.replace(/\.mts$/, '.js')
  const functionSnippet = existsSync(path.join(root, functionFile))
    ? read(functionFile)
    : null
  modules.push({
    adaptation: adaptations[converted] || null,
    lifecycle: lifecycle.modules[relative]?.status || 'active',
    storageCoupling,
    brandCoupling,
    functionSnippet,
    id: relative,
    file,
    converted: entry
      ? 'catalog/' + Object.keys(entry.files).find(f => f.endsWith('.mts'))
      : null,
    category,
    summary:
      source
        .match(/@file\s+([\s\S]*?)\*\//)?.[1]
        .replace(/^\s*\* ?/gm, '')
        .trim()
        .slice(0, 1800) || 'No file-level description supplied.',
    methods,
    imports,
    dependencies,
    bytes: Buffer.byteLength(source),
    lines: source.split('\n').length,
    parse: error ? { status: 'fail', error } : { status: 'pass' },
    importCheck: importResult || null,
    tests: suites,
    testState,
    recommendation: ownFindings.length ? 'Hold for review' : review[0],
    rationale: review[1],
    findings: ownFindings.map(f => f.id),
    snippetCommand: entry
      ? `vowen inline ${id} --root /path/to/repo --dry-run`
      : null,
  })
}
const categories = [...new Set(modules.map(m => m.category))]
  .toSorted()
  .map(name => {
    const group = modules.filter(m => m.category === name)
    return {
      name,
      recommendation: briefs[name]?.[0] || 'Specialized',
      rationale: briefs[name]?.[1] || 'Needs case-by-case review.',
      modules: group.length,
      methods: group.reduce(
        (n, m) =>
          n +
          m.methods.filter(f => f.kind === 'function' || f.kind === 'method')
            .length,
        0,
      ),
      behaviorModules: group.filter(m => m.tests.length).length,
      importModules: group.filter(m => m.importCheck?.status === 'pass').length,
      bytes: group.reduce((n, m) => n + m.bytes, 0),
    }
  })
const plugins = [
  [
    'exact-alias',
    'Promote',
    'Exact import aliases for replacing a known dispatcher or local implementation. No regex or prefix matching.',
    'Use when a build needs a deterministic replacement; do not silently redirect adjacent subpaths.',
  ],
  [
    'unreachable',
    'Promote',
    'Temporary export-shaped stubs whose presence in emitted code fails the build.',
    'Use only for paths disabled by the build configuration; both dead and live branches are tested.',
  ],
  [
    'source-override',
    'Promote',
    'A full source replacement gated by the original SHA-256.',
    'Useful for a pinned snapshot or compatibility workaround. A source update fails until reviewed; replacement behavior remains the consumer’s responsibility.',
  ],
  [
    'output-policy',
    'Promote',
    'Post-build JavaScript size/chunk budgets and forbidden emitted-import checks.',
    'Useful for hooks and single-file tools. It checks emitted import metadata, not all possible dynamic require strings.',
  ],
  [
    'build-report',
    'Promote',
    'Rendered module sizes, exports and import lists in a JSON report.',
    'Useful evidence for bundle changes; it is not runtime coverage or a proof that arbitrary dynamic code cannot execute.',
  ],
  [
    'direct-cjs-calls',
    'Promote',
    'Rewrite indirect (0, obj.prop)(...) CJS interop calls to direct obj.prop(...) calls for allowlisted or provably this-free exports.',
    'Preserves indirect eval and this-sensitive exports while avoiding indirect-call overhead before minification.',
  ],
  [
    'bundle-stub',
    'Hold for review',
    'Legacy path-regex replacement with an empty CommonJS object.',
    'Do not copy by default: it can erase reachable side effects or exports. Use unreachable assertions.',
  ],
  [
    'define-guarded',
    'Hold for review',
    'Template AST-driven replacement of compile-time reads.',
    'Confirmed computed-member bug; scope/shadowing and mutation targets need a complete regression suite.',
  ],
  [
    'lib-snapshot-fix',
    'Hold for review',
    'Regex deferral of eager AsyncLocalStorage construction.',
    'Known-version workaround only. A digest-gated source override is easier to review.',
  ],
  [
    'engine-gate-fold',
    'Reference only',
    'Fold semver/runtime branches using the target engine interval.',
    'Useful specialist optimization, but it brings semver, source maps, parser and binding analysis. Port the tests before promotion.',
  ],
  [
    'factory-collision',
    'Reference only',
    'Detect and rename repeated CommonJS require factories in prebundles.',
    'Useful for nested prebundles. Requires scope-aware AST and source-map tests; not needed for ordinary builds.',
  ],
  [
    'bundle-regions',
    'Reference only',
    'Normalize paths in emitted region comments.',
    'Cosmetic, not a size optimization. A text regex may also encounter matching text inside a template literal; prefer comment-aware edits.',
  ],
].map(([id, status, summary, rationale]) => {
  const promoted = status === 'Promote'
  const file = promoted
    ? `packages/pasta/rolldown/plugins/${id}.mts`
    : `packages/pasta/rolldown/reference/${id}.mts`
  return {
    id,
    status,
    summary,
    rationale,
    file,
    code: read(file),
    test: promoted
      ? 'test/vowen/plugin/catalog.test.mts'
      : id === 'define-guarded'
        ? 'test/vowen/audit-behavior.test.mts'
        : null,
    command: promoted
      ? `vowen inline rolldown/${id} --root /path/to/repo --dry-run`
      : null,
  }
})
const data = {
  generated: new Date().toISOString(),
  runtime: checks.runtime,
  platform: checks.platform,
  arch: checks.arch,
  scope: {
    rawFiles: walk('packages/pasta/codemods/source').length,
    sourceModules: modules.length,
    categories: categories.length,
    runtimeSymbols: modules.reduce((n, m) => n + m.methods.length, 0),
    functions: modules.reduce(
      (n, m) =>
        n +
        m.methods.filter(f => f.kind === 'function' || f.kind === 'method')
          .length,
      0,
    ),
    importChecks: checks.imports.length,
    importPass: checks.imports.filter(x => x.status === 'pass').length,
    replacementChecks: checks.replacements.length,
    replacementPass: checks.replacements.filter(x => x.status === 'pass')
      .length,
    behaviorTests: upstream.numPassedTests + extra.numPassedTests,
    behaviorFiles: upstream.testResults.length + extra.testResults.length,
    nodeTests: localTests,
  },
  categories,
  modules,
  plugins,
  findings,
  replacements: checks.replacements,
  tests: {
    extra: {
      total: extra.numTotalTests,
      passed: extra.numPassedTests,
      failed: extra.numFailedTests,
    },
    upstream: {
      total: upstream.numTotalTests,
      passed: upstream.numPassedTests,
      failed: upstream.numFailedTests,
    },
    permissionBoundary: checks.permissions,
    unexecutedPreparedFiles:
      inventory.selected.length +
      extraInventory.selected.length -
      upstream.testResults.length -
      extra.testResults.length,
    skippedUpstream: inventory.skipped.length,
  },
  sources: [
    {
      title: 'Rolldown plugin API',
      url: 'https://rolldown.rs/reference/Interface.Plugin',
    },
    {
      title: 'Rolldown dead-code elimination',
      url: 'https://rolldown.rs/in-depth/dead-code-elimination',
    },
    {
      title: 'Raw utility provenance',
      url: '../packages/pasta/codemods/provenance.json',
    },
    {
      title: 'Template plugin provenance',
      url: '../packages/pasta/rolldown/reference/index.json',
    },
    {
      title: 'Detailed import and replacement checks',
      url: 'audit/catalog-checks.json',
    },
    {
      title: 'Strict upstream test results',
      url: 'audit/utilities-strict-results.json',
    },
    {
      title: 'Strict supplemental test results',
      url: 'audit/extra-strict-results.json',
    },
    { title: 'Vowen and plugin test results', url: 'audit/vowen-tests.xml' },
  ],
}
writeFileSync(
  path.resolve(
    process.env.VOWEN_AUDIT_JSON ||
      path.join(root, 'docs/audit/catalog-audit.json'),
  ),
  JSON.stringify(data) + '\n',
)
writeFileSync(
  path.resolve(
    process.env.VOWEN_AUDIT_JS ||
      path.join(root, 'docs/audit/catalog-audit-data.js'),
  ),
  'window.VOWEN_AUDIT = ' +
    JSON.stringify(data).replaceAll('<', '\\u003c') +
    ';\n',
)
console.log(JSON.stringify(data.scope, null, 2))
