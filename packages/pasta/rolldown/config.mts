// Copy into your project and adjust paths and budgets. Requires Rolldown 1.5+.
import { directCjsCalls } from './plugins/direct-cjs-calls.mts'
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
  output: {
    charset: 'ascii',
    comments: { annotation: true, jsdoc: false, legal: true },
    dir: 'dist',
    format: 'esm',
    postBanner: chunk => (chunk.isEntry ? '//# allFunctionsCalledOnLoad' : ''),
    sourcemap: true,
  },
  plugins: [
    directCjsCalls(),
    outputPolicy({ maxBytes: 250_000 }),
    buildReport(),
  ],
}
