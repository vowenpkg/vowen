import { describe, expect, it } from 'vitest'

import { naturalCompare } from '../../../../../../../../packages/ai/catalog/skills/vowen/shared/scripts/natural-sort.mts'

describe('natural string comparison', () => {
  it('orders numeric portions by their value', () => {
    expect(naturalCompare('file2', 'file10')).toBeLessThan(0)
    expect(naturalCompare('img10', 'img2')).toBeGreaterThan(0)
  })

  it('compares without case or accent differences', () => {
    expect(naturalCompare('Readme', 'README')).toBe(0)
    expect(naturalCompare('café', 'cafe')).toBe(0)
  })
})
