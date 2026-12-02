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
    label: 'Vowen',
    pathMarkers: [],
    payoff: [
      'Find documented local hook bypass phrases and their source README. The lookup never grants authorization.',
    ],
    serverNames: ['vowen'],
    taskTerms: [
      'bypass phrase',
      'force-push bypass',
      'guard bypass',
      'hook bypass',
      'hook authorization phrase',
      'non-vowen push bypass',
    ],
    toolPrefixes: ['mcp__vowen__hook_bypass'],
  },
  {
    binaries: [],
    hosts: [],
    label: 'Fallow',
    pathMarkers: [],
    payoff: ['Analyze dead code or find deterministic duplication.'],
    serverNames: ['vowen-fallow'],
    taskTerms: ['dead code', 'duplicate code', 'code duplication', 'fallow'],
    toolPrefixes: [
      'mcp__vowen-fallow__analyze',
      'mcp__vowen-fallow__find_duplicates',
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
    serverNames: ['vowen-grafana'],
    taskTerms: [
      'grafana',
      'prometheus query',
      'mimir query',
      'tempo trace',
      'traceql',
    ],
    toolPrefixes: [
      'mcp__vowen-grafana__search_dashboards',
      'mcp__vowen-grafana__get_dashboard',
      'mcp__vowen-grafana__list_datasources',
      'mcp__vowen-grafana__query_prometheus',
      'mcp__vowen-grafana__query_prometheus_range',
      'mcp__vowen-grafana__search_traces',
      'mcp__vowen-grafana__get_trace',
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
    serverNames: ['vowen-1password'],
    taskTerms: ['1password', 'credential', 'secret reference', 'vault'],
    toolPrefixes: ['mcp__vowen-1password__'],
  },
  {
    binaries: [],
    hosts: [],
    label: 'Browser',
    pathMarkers: [],
    payoff: [
      'Use OpenCode Browse through vowen-browser for read-only work in the paired Chrome session. Use agent-browser for isolated flows and browser verification.',
    ],
    serverNames: ['vowen-agent-browser', 'vowen-browser'],
    taskTerms: [
      'agent-browser',
      'authenticated browser',
      'browser automation',
      'browser session',
      'browser flow',
      'saved flow',
      'web login',
    ],
    toolPrefixes: ['mcp__vowen-agent-browser__', 'mcp__vowen-browser__'],
  },
  {
    binaries: ['agent-desktop'],
    hosts: [],
    label: 'Desktop',
    pathMarkers: [],
    payoff: [
      'Inspect desktop accessibility state and control the host or an agent-desktop guest. The macOS guest isolates its desktop and disk but shares the host network; desktop actions require the explicit connector-write phrase.',
    ],
    serverNames: ['vowen-agent-desktop'],
    taskTerms: [
      'agent desktop',
      'computer use',
      'desktop automation',
      'desktop app',
      'desktop sandbox',
      'macos vm',
      'virtual machine',
    ],
    toolPrefixes: [
      'mcp__vowen-agent-desktop__desktop_get_',
      'mcp__vowen-agent-desktop__desktop_find',
      'mcp__vowen-agent-desktop__desktop_list_',
      'mcp__vowen-agent-desktop__desktop_sandbox_',
    ],
  },
  {
    binaries: [],
    hosts: [],
    label: 'FFF',
    pathMarkers: [],
    payoff: [
      'Search file names and contents with frecency ranking and multi-pattern queries.',
    ],
    serverNames: ['vowen-fff'],
    taskTerms: ['code search', 'find files', 'grep', 'ripgrep', 'search files'],
    toolPrefixes: [
      'mcp__vowen-fff__grep',
      'mcp__vowen-fff__find_files',
      'mcp__vowen-fff__multi_grep',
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
    serverNames: ['vowen-linear'],
    taskTerms: ['linear', 'project cycle', 'project issue'],
    toolPrefixes: ['mcp__vowen-linear__'],
  },
  {
    binaries: [],
    hosts: ['notion.com', 'notion.so'],
    label: 'Notion',
    pathMarkers: [],
    payoff: [
      'Search and update workspace pages, databases, and comments as structured blocks. If the Notion MCP is unavailable, use OpenCode Browse with a narrowly scoped, user-confirmed task.',
    ],
    serverNames: ['vowen-notion'],
    taskTerms: ['notion', 'workspace database', 'workspace page'],
    toolPrefixes: ['mcp__vowen-notion__'],
  },
  {
    binaries: [],
    hosts: ['docs.readme.com', 'readme.com'],
    label: 'ReadMe',
    pathMarkers: [],
    payoff: ['Query product and API documentation as structured content.'],
    serverNames: ['vowen-readme'],
    taskTerms: ['api documentation', 'readme docs'],
    toolPrefixes: ['mcp__vowen-readme__'],
  },
  {
    binaries: [],
    hosts: ['refero.design'],
    label: 'Refero',
    pathMarkers: [],
    payoff: ['Find reference screens, flows, styles, and similar designs.'],
    serverNames: ['vowen-refero'],
    taskTerms: ['design reference', 'refero', 'screen inspiration'],
    toolPrefixes: ['mcp__vowen-refero__'],
  },
  {
    binaries: [],
    hosts: ['sanity.io'],
    label: 'Sanity',
    pathMarkers: [],
    payoff: [
      'Query and update structured CMS content through the configured project.',
    ],
    serverNames: ['vowen-sanity'],
    taskTerms: ['cms content', 'content lake', 'sanity'],
    toolPrefixes: ['mcp__vowen-sanity__'],
  },
  {
    binaries: [],
    hosts: ['slack.com'],
    label: 'Slack',
    pathMarkers: [],
    payoff: [
      'Read channels and threads as typed records and post operator-authored messages. If the Slack MCP is unavailable, use OpenCode Browse with a narrowly scoped, user-confirmed task.',
    ],
    serverNames: ['vowen-slack', 'feet-slack'],
    taskTerms: ['channel message', 'slack', 'thread message'],
    toolPrefixes: ['mcp__vowen-slack__', 'mcp__feet-slack__'],
  },
]
