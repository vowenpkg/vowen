import { describe, expect, it } from 'vitest'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '../../../../../../../../packages/ai/catalog/skills/vowen/shared/scripts/json-format.mts'

describe('Vowen JSON formatting', () => {
  it('uses two-space indentation by default', () => {
    expect(stringifyWithFormatting({ name: 'npm-mockup' })).toBe(
      '{\n  "name": "npm-mockup"\n}\n',
    )
    expect(getDefaultFormatting()).toEqual({ indent: 2, newline: '\n' })
  })

  it('honors an explicit indentation setting', () => {
    expect(
      stringifyWithFormatting(
        { enabled: true },
        { indent: 0, newline: '\r\n' },
      ),
    ).toBe('{"enabled":true}\r\n')
  })
})
