import { fileURLToPath } from 'node:url'
export const TEST_UNIT_NPM_FIXTURE_DIR = fileURLToPath(
  new URL('./unit/fixture/npm/', import.meta.url),
)
