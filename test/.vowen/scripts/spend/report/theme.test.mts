import assert from 'node:assert/strict'
import test from 'node:test'

import {
  THEME_CSS,
  THEME_TOKENS,
} from '../../../../../.vowen/scripts/spend/report/theme.mts'

test('THEME_TOKENS defines light and dark CSS custom properties', () => {
  assert.match(THEME_TOKENS, /:root\s*\{/)
  assert.match(THEME_TOKENS, /--background:\s*#ffffff;/)
  assert.match(THEME_TOKENS, /--foreground:\s*#0a0a0a;/)
  assert.match(THEME_TOKENS, /--muted:\s*#f5f5f5;/)
  assert.match(THEME_TOKENS, /--muted-foreground:\s*#737373;/)
  assert.match(THEME_TOKENS, /--border:\s*#e5e5e5;/)
  assert.match(THEME_TOKENS, /--accent:\s*#8c50ff;/)
  assert.match(THEME_TOKENS, /--accent-foreground:\s*#ffffff;/)
  assert.match(THEME_TOKENS, /--radius:\s*0\.5rem;/)
  assert.match(THEME_TOKENS, /@media \(prefers-color-scheme: dark\)/)
})

test('THEME_CSS embeds THEME_TOKENS and styles report elements via variables', () => {
  assert.equal(THEME_CSS.startsWith(THEME_TOKENS), true)
  assert.match(THEME_CSS, /background:\s*var\(--background\);/)
  assert.match(THEME_CSS, /color:\s*var\(--foreground\);/)
  assert.match(THEME_CSS, /\.chart,\s*\.bar\s*\{\s*font-family:\s*ui-monospace/)
  assert.match(THEME_CSS, /details\.band/)
  assert.match(THEME_CSS, /\.picker select/)
  assert.match(THEME_CSS, /\.saved/)
})
