import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { chart, splitCharts } from './charts.mts'
import type { Measurement } from './charts.mts'

interface ChartMetadata {
  fixture: string
  node: string
  jsdom: string
  rounds: number
  timestamp: string
  candidateCommit: string
  engines: Array<{ name: string }>
}

const titles: Record<string, string> = {
  atomic: 'Utility-class queries',
  attributes: 'Attribute selectors',
  components: 'Component queries',
  documentation: 'Documentation queries',
  forms: 'Form state selectors',
  identifiers: 'Basic selectors',
  logical: 'Logical selectors',
  positional: 'Position selectors',
  relationships: 'Relationships',
}

const fixtureLabels: Record<string, string> = {
  atomic: 'Utility-class fixture',
  components: 'Component fixture',
  documentation: 'Documentation fixture',
}

// Render recorded measurements without running the benchmarks again.
export async function writeBenchmarkCharts(
  output: string,
  metadata: ChartMetadata,
  rows: Measurement[],
): Promise<void> {
  for (const group of splitCharts(rows)) {
    writeFileSync(
      path.join(output, `${group.name}.svg`),
      await chart(
        titles[group.rows[0]!.category] ?? group.name,
        metadata.engines.map(engine =>
          engine.name.replace(/ (\d+\.\d+\.\d+)/, ' v$1'),
        ),
        group.rows,
        `${fixtureLabels[metadata.fixture] ?? 'Query fixture'} · Node.js ${metadata.node} · \`jsdom\` v${metadata.jsdom}`,
        {
          revision: `${metadata.timestamp.slice(0, 10)} · ${metadata.candidateCommit.slice(0, 8)}`,
        },
      ),
    )
  }
}
