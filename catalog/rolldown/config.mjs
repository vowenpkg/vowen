// Copy into your project and adjust paths and budgets. Requires your Rolldown.
import { outputPolicy } from './plugins/output-policy.mjs'
import { buildReport } from './plugins/build-report.mjs'
export default {
  input: 'src/index.mjs',
  platform: 'node',
  output: { dir: 'dist', format: 'esm', sourcemap: true },
  plugins: [outputPolicy({ maxBytes: 250_000 }), buildReport()],
}
