export interface McpRecommendation {
  readonly binaries: readonly string[]
  readonly hosts: readonly string[]
  readonly label: string
  readonly pathMarkers: readonly string[]
  readonly payoff: readonly string[]
  readonly serverNames: readonly string[]
  readonly taskTerms: readonly string[]
  readonly toolPrefixes: readonly string[]
}

export const MCP_RECOMMENDATIONS: readonly McpRecommendation[] = [
  {
    binaries: [],
    hosts: [],
    label: 'Keel',
    pathMarkers: [],
    payoff: [
      'Find documented local hook bypass phrases and their source README. The lookup never grants authorization.',
    ],
    serverNames: ['keel'],
    taskTerms: [
      'bypass phrase',
      'force-push bypass',
      'guard bypass',
      'hook bypass',
      'hook authorization phrase',
      'non-keel push bypass',
    ],
    toolPrefixes: ['mcp__keel__hook_bypass'],
  },
  {
    binaries: [],
    hosts: [],
    label: 'Fallow',
    pathMarkers: [],
    payoff: ['Analyze dead code or find deterministic duplication.'],
    serverNames: ['keel-fallow'],
    taskTerms: ['dead code', 'duplicate code', 'code duplication', 'fallow'],
    toolPrefixes: [
      'mcp__keel-fallow__analyze',
      'mcp__keel-fallow__find_duplicates',
    ],
  },
  {
    binaries: [],
    hosts: [],
    label: 'Grafana',
    pathMarkers: [],
    payoff: [
      'Use the exposed Grafana dashboard, Prometheus/Mimir, and Tempo tools.',
    ],
    serverNames: ['keel-grafana'],
    taskTerms: [
      'grafana',
      'prometheus query',
      'mimir query',
      'tempo trace',
      'traceql',
    ],
    toolPrefixes: [
      'mcp__keel-grafana__search_dashboards',
      'mcp__keel-grafana__get_dashboard',
      'mcp__keel-grafana__list_datasources',
      'mcp__keel-grafana__query_prometheus',
      'mcp__keel-grafana__query_prometheus_range',
      'mcp__keel-grafana__search_traces',
      'mcp__keel-grafana__get_trace',
    ],
  },
  {
    binaries: ['op'],
    hosts: ['1password.com'],
    label: '1Password',
    pathMarkers: ['op://'],
    payoff: [
      'Read approved vault fields without placing secrets in commands or files.',
    ],
    serverNames: ['keel-1password'],
    taskTerms: ['1password', 'credential', 'secret reference', 'vault'],
    toolPrefixes: ['mcp__keel-1password__'],
  },
  {
    binaries: [],
    hosts: [],
    label: 'Browser',
    pathMarkers: [],
    payoff: [
      'Use the persistent keel Chrome profile for signed-in sites and OAuth. The MCP config starts it automatically; run pnpm run chrome:session --login when a person must sign in.',
    ],
    serverNames: ['keel-chrome-session'],
    taskTerms: [
      'authenticated browser',
      'browser login',
      'browser session',
      'oauth',
      'sign in',
      'signed in',
      'web login',
    ],
    toolPrefixes: ['mcp__keel-chrome-session__'],
  },
  {
    binaries: ['chrome-devtools-mcp', 'lighthouse'],
    hosts: [],
    label: 'Chrome DevTools',
    pathMarkers: ['--remote-debugging-port'],
    payoff: [
      'Inspect console and network activity, run Lighthouse and heap diagnostics, evaluate service workers, and manage browser extensions.',
    ],
    serverNames: ['keel-chrome-devtools'],
    taskTerms: [
      'browser extension',
      'chrome devtools',
      'console message',
      'console messages',
      'heap snapshot',
      'lighthouse',
      'network request',
      'service worker',
    ],
    toolPrefixes: ['mcp__keel-chrome-devtools__'],
  },
  {
    binaries: [],
    hosts: [],
    label: 'FFF',
    pathMarkers: [],
    payoff: [
      'Search file names and contents with frecency ranking and multi-pattern queries.',
    ],
    serverNames: ['keel-fff'],
    taskTerms: ['code search', 'find files', 'grep', 'ripgrep', 'search files'],
    toolPrefixes: [
      'mcp__keel-fff__grep',
      'mcp__keel-fff__find_files',
      'mcp__keel-fff__multi_grep',
    ],
  },
  {
    binaries: [],
    hosts: ['linear.app'],
    label: 'Linear',
    pathMarkers: [],
    payoff: [
      'Read and update issues, projects, cycles, comments, and statuses.',
    ],
    serverNames: ['keel-linear'],
    taskTerms: ['linear', 'project cycle', 'project issue'],
    toolPrefixes: ['mcp__keel-linear__'],
  },
  {
    binaries: [],
    hosts: ['notion.com', 'notion.so'],
    label: 'Notion',
    pathMarkers: [],
    payoff: [
      'Search and update workspace pages, databases, and comments as structured blocks. If the Notion MCP is unavailable, use the signed-in site through keel-chrome-session.',
    ],
    serverNames: ['keel-notion'],
    taskTerms: ['notion', 'workspace database', 'workspace page'],
    toolPrefixes: ['mcp__keel-notion__'],
  },
  {
    binaries: ['playwright'],
    hosts: [],
    label: 'Playwright',
    pathMarkers: [],
    payoff: [
      'Use the isolated browser for public pages and untrusted browsing. Use the persistent keel browser for signed-in sites and OAuth.',
    ],
    serverNames: ['keel-playwright'],
    taskTerms: ['anonymous browsing', 'isolated browser', 'public browsing'],
    toolPrefixes: ['mcp__keel-playwright__'],
  },
  {
    binaries: [],
    hosts: ['docs.readme.com', 'readme.com'],
    label: 'ReadMe',
    pathMarkers: [],
    payoff: ['Query product and API documentation as structured content.'],
    serverNames: ['keel-readme'],
    taskTerms: ['api documentation', 'readme docs'],
    toolPrefixes: ['mcp__keel-readme__'],
  },
  {
    binaries: [],
    hosts: ['refero.design'],
    label: 'Refero',
    pathMarkers: [],
    payoff: ['Find reference screens, flows, styles, and similar designs.'],
    serverNames: ['keel-refero'],
    taskTerms: ['design reference', 'refero', 'screen inspiration'],
    toolPrefixes: ['mcp__keel-refero__'],
  },
  {
    binaries: [],
    hosts: ['sanity.io'],
    label: 'Sanity',
    pathMarkers: [],
    payoff: [
      'Query and update structured CMS content through the configured project.',
    ],
    serverNames: ['keel-sanity'],
    taskTerms: ['cms content', 'content lake', 'sanity'],
    toolPrefixes: ['mcp__keel-sanity__'],
  },
  {
    binaries: [],
    hosts: ['slack.com'],
    label: 'Slack',
    pathMarkers: [],
    payoff: [
      'Read channels and threads as typed records and post operator-authored messages. If the Slack MCP is unavailable, use the signed-in site through keel-chrome-session.',
    ],
    serverNames: ['keel-slack', 'feet-slack'],
    taskTerms: ['channel message', 'slack', 'thread message'],
    toolPrefixes: ['mcp__keel-slack__', 'mcp__feet-slack__'],
  },
]
