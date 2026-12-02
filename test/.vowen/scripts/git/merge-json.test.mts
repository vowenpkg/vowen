import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { mergeLandJson } from '../../../../.vowen/scripts/git/merge-json.mts'

function buf(text: string): Buffer {
  return Buffer.from(text, 'utf8')
}

describe('mergeLandJson', () => {
  it('merges non-conflicting changes across sorted objects, nested objects, and deletions', () => {
    const base = buf(
      '{\n  "a": 1,\n  "b": {\n    "x": true,\n    "y": "old"\n  },\n  "c": [\n    1,\n    2\n  ],\n  "e": 5\n}\n',
    )
    const current = buf(
      '{\n  "a": 2,\n  "b": {\n    "x": true,\n    "y": "old"\n  },\n  "c": [\n    1,\n    2\n  ],\n  "e": 5\n}\n',
    )
    const incoming = buf(
      '{\n  "a": 1,\n  "b": {\n    "x": true,\n    "y": "new",\n    "z": null\n  },\n  "c": [\n    1,\n    2\n  ],\n  "d": 4\n}\n',
    )

    const merged = mergeLandJson(current, base, incoming)
    assert.equal(
      merged?.toString('utf8'),
      '{\n  "a": 2,\n  "b": {\n    "x": true,\n    "y": "new",\n    "z": null\n  },\n  "c": [\n    1,\n    2\n  ],\n  "d": 4\n}\n',
    )
  })

  it('merges canonical arrays cleanly when only one side changed', () => {
    const base = buf('{\n  "a": 1,\n  "c": [\n    1,\n    2\n  ]\n}\n')
    const current = buf('{\n  "a": 2,\n  "c": [\n    1,\n    2\n  ]\n}\n')
    const incoming = buf(
      '{\n  "a": 1,\n  "c": [\n    1,\n    2,\n    3\n  ]\n}\n',
    )

    const merged = mergeLandJson(current, base, incoming)
    assert.equal(
      merged?.toString('utf8'),
      '{\n  "a": 2,\n  "c": [\n    1,\n    2,\n    3\n  ]\n}\n',
    )
  })

  it('handles unsorted keys, single-side reordering, and matching two-side reordering', () => {
    const base = buf('{\n  "z": 1,\n  "a": 2\n}\n')
    const current = buf('{\n  "z": 1,\n  "a": 3\n}\n')
    const incoming = buf('{\n  "z": 1,\n  "a": 2,\n  "m": 4\n}\n')

    assert.equal(
      mergeLandJson(current, base, incoming)?.toString('utf8'),
      '{\n  "z": 1,\n  "a": 3,\n  "m": 4\n}\n',
    )

    const reorderedCurrent = buf('{\n  "a": 2,\n  "z": 1\n}\n')
    assert.equal(
      mergeLandJson(reorderedCurrent, base, incoming)?.toString('utf8'),
      '{\n  "a": 2,\n  "z": 1,\n  "m": 4\n}\n',
    )

    const reorderedIncoming = buf('{\n  "a": 2,\n  "z": 9\n}\n')
    assert.equal(
      mergeLandJson(reorderedCurrent, base, reorderedIncoming)?.toString(
        'utf8',
      ),
      '{\n  "a": 2,\n  "z": 9\n}\n',
    )
  })

  it('returns undefined when both sides reorder existing keys differently', () => {
    const base = buf('{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}\n')
    const current = buf('{\n  "b": 2,\n  "a": 1,\n  "c": 3\n}\n')
    const incoming = buf('{\n  "c": 3,\n  "a": 1,\n  "b": 2\n}\n')

    assert.equal(mergeLandJson(current, base, incoming), undefined)
  })

  it('preserves formatting changes such as CRLF, tabs, and missing trailing newline', () => {
    const base = buf('{\n  "a": 1,\n  "b": 2\n}\n')
    const current = buf('{\r\n\t"a": 10,\r\n\t"b": 2\r\n}')
    const incoming = buf('{\n  "a": 1,\n  "b": 20\n}\n')

    const merged = mergeLandJson(current, base, incoming)
    assert.equal(merged?.toString('utf8'), '{\r\n\t"a": 10,\r\n\t"b": 20\r\n}')
  })

  it('resolves identical concurrent edits and mutual deletions without conflict', () => {
    const base = buf('{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}\n')
    const current = buf('{\n  "a": 9,\n  "c": 3\n}\n')
    const incoming = buf('{\n  "a": 9,\n  "c": 4\n}\n')

    assert.equal(
      mergeLandJson(current, base, incoming)?.toString('utf8'),
      '{\n  "a": 9,\n  "c": 4\n}\n',
    )
  })

  it('returns undefined on invalid UTF-8, invalid JSON, or non-canonical JSON formatting', () => {
    const valid = buf('{}')
    assert.equal(
      mergeLandJson(Buffer.from([0xff, 0xfe]), valid, valid),
      undefined,
    )
    assert.equal(mergeLandJson(buf('{invalid'), valid, valid), undefined)
    assert.equal(mergeLandJson(buf('{"a": 1}'), valid, valid), undefined)
  })

  it('returns undefined on formatting conflicts, array conflicts, primitive conflicts, key conflicts, and nested conflicts', () => {
    // Formatting conflict (different indents)
    assert.equal(
      mergeLandJson(
        buf('{\n    "a": 1\n}\n'),
        buf('{\n  "a": 1\n}\n'),
        buf('{\n\t"a": 1\n}\n'),
      ),
      undefined,
    )

    // Array conflict (both changed array with different length or same length different elements)
    assert.equal(
      mergeLandJson(
        buf('{\n  "arr": [\n    1\n  ]\n}\n'),
        buf('{\n  "arr": []\n}\n'),
        buf('{\n  "arr": [\n    2\n  ]\n}\n'),
      ),
      undefined,
    )
    assert.equal(
      mergeLandJson(
        buf('{\n  "arr": [\n    1,\n    2\n  ]\n}\n'),
        buf('{\n  "arr": [\n    1\n  ]\n}\n'),
        buf('{\n  "arr": [\n    1,\n    3\n  ]\n}\n'),
      ),
      undefined,
    )
    assert.equal(
      mergeLandJson(
        buf('{\n  "arr": [\n    1,\n    9\n  ]\n}\n'),
        buf('{\n  "arr": [\n    1,\n    2\n  ]\n}\n'),
        buf('{\n  "arr": [\n    1,\n    3\n  ]\n}\n'),
      ),
      undefined,
    )

    // Object key count mismatch and same-length different key order in equalLandJson
    assert.equal(
      mergeLandJson(
        buf('{\n  "obj": {\n    "a": 1\n  }\n}\n'),
        buf('{\n  "obj": {\n    "a": 1,\n    "b": 2\n  }\n}\n'),
        buf('{\n  "obj": {\n    "a": 1,\n    "b": 2\n  }\n}\n'),
      )?.toString('utf8'),
      '{\n  "obj": {\n    "a": 1\n  }\n}\n',
    )
    assert.equal(
      mergeLandJson(
        buf('{\n  "obj": {\n    "b": 2,\n    "a": 1\n  }\n}\n'),
        buf('{\n  "obj": {\n    "a": 1,\n    "b": 2\n  }\n}\n'),
        buf('{\n  "obj": {\n    "a": 1,\n    "b": 3\n  }\n}\n'),
      )?.toString('utf8'),
      '{\n  "obj": {\n    "b": 3,\n    "a": 1\n  }\n}\n',
    )

    // Conflicting primitive values
    assert.equal(
      mergeLandJson(
        buf('{\n  "a": 1\n}\n'),
        buf('{\n  "a": 0\n}\n'),
        buf('{\n  "a": 2\n}\n'),
      ),
      undefined,
    )

    // Conflicting nested object
    assert.equal(
      mergeLandJson(
        buf('{\n  "nested": {\n    "k": "x"\n  }\n}\n'),
        buf('{\n  "nested": {\n    "k": "base"\n  }\n}\n'),
        buf('{\n  "nested": {\n    "k": "y"\n  }\n}\n'),
      ),
      undefined,
    )
  })
})
