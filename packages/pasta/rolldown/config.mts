// Copy into your project and adjust paths and budgets. Requires Rolldown 1.4+.
import { outputPolicy } from './plugins/output-policy.mts'
import { buildReport } from './plugins/build-report.mts'
export default {
  input: 'src/index.mjs',
  platform: 'node',
  experimental: {
    cache: {
      dir: 'node_modules/.cache/rolldown',
      buildDependencies: ['rolldown.config.mts', 'pnpm-lock.yaml'],
      assumeUnchanged: ['**/node_modules/**'],
    },
  },
  output: { dir: 'dist', format: 'esm', sourcemap: true },
  plugins: [outputPolicy({ maxBytes: 250_000 }), buildReport()],
}
