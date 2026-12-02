import assert from 'node:assert/strict'
import test from 'node:test'

import {
  carriesImageInput,
  decodedByteLength,
  findImageInputs,
  formatImageAssessment,
  replaceImageInputs,
  replaceImageInputsWithPlaceholder,
} from '../../../../../../.vowen/scripts/ai/balancer/image/inputs.mts'

function base64ImageBlock(data: string, mediaType = 'image/png') {
  return {
    source: {
      data,
      media_type: mediaType,
      type: 'base64',
    },
    type: 'image',
  }
}

test('decodedByteLength computes approximate decoded sizes with and without padding', () => {
  assert.equal(decodedByteLength(''), 0)
  assert.equal(decodedByteLength('AQID'), 3)
  assert.equal(decodedByteLength('AQIDBA=='), 4)
  assert.equal(decodedByteLength('AQIDBAU='), 5)
})

test('findImageInputs and carriesImageInput ignore non-record bodies and non-base64 images', () => {
  assert.deepEqual(findImageInputs(null), [])
  assert.deepEqual(findImageInputs([]), [])
  assert.deepEqual(findImageInputs('raw'), [])
  assert.deepEqual(findImageInputs({}), [])
  assert.deepEqual(findImageInputs({ messages: 'not-array' }), [])
  assert.deepEqual(
    findImageInputs({
      messages: [
        null,
        { content: 'plain text' },
        {
          content: [
            null,
            { text: 'hello', type: 'text' },
            {
              source: { type: 'url', url: 'https://example.com/img.png' },
              type: 'image',
            },
            { source: null, type: 'image' },
            {
              source: { data: 123, media_type: 'image/png', type: 'base64' },
              type: 'image',
            },
            { source: { data: 'AQID', type: 'base64' }, type: 'image' },
          ],
          role: 'user',
        },
      ],
    }),
    [],
  )
  assert.equal(
    carriesImageInput({ messages: [{ content: 'hi', role: 'user' }] }),
    false,
  )
})

test('findImageInputs and carriesImageInput extract base64 image blocks in order', () => {
  const body = {
    messages: [
      { content: 'string-content', role: 'user' },
      {
        content: [
          { text: 'first', type: 'text' },
          base64ImageBlock('AQID', 'image/png'),
        ],
        role: 'user',
      },
      {
        content: [base64ImageBlock('AQIDBA==', 'image/jpeg')],
        role: 'user',
      },
    ],
  }
  assert.equal(carriesImageInput(body), true)
  assert.deepEqual(findImageInputs(body), [
    { blockIndex: 1, data: 'AQID', mediaType: 'image/png', messageIndex: 1 },
    {
      blockIndex: 0,
      data: 'AQIDBA==',
      mediaType: 'image/jpeg',
      messageIndex: 2,
    },
  ])
})

test('formatImageAssessment renders labelled assessment with trimmed prose', () => {
  const text = formatImageAssessment({
    assessment: '  Shows a passing test log.  \n',
    image: {
      blockIndex: 0,
      data: 'AQIDBA==',
      mediaType: 'image/webp',
      messageIndex: 0,
    },
    model: 'claude-vision',
  })
  assert.equal(
    text,
    [
      '[image replaced by an assessment — image/webp, ~4 bytes, read by claude-vision]',
      'Shows a passing test log.',
      '[end of image assessment — the text above describes an image this model cannot see]',
    ].join('\n'),
  )
})

test('replaceImageInputsWithPlaceholder passes through bodies without images', () => {
  const body = {
    messages: [{ content: [{ text: 'hi', type: 'text' }], role: 'user' }],
  }
  const result = replaceImageInputsWithPlaceholder(body, 'assessor unavailable')
  assert.equal(result.replaced, 0)
  assert.equal(result.body, body)
})

test('replaceImageInputsWithPlaceholder replaces images immutably and preserves non-image blocks', () => {
  const body = {
    messages: [
      { content: 'keep-string', role: 'user' },
      { content: [], role: 'assistant' },
      {
        content: [
          { text: 'look at this:', type: 'text' },
          base64ImageBlock('AQIDBA==', 'image/png'),
        ],
        role: 'user',
      },
    ],
    model: 'text-only',
  }
  const result = replaceImageInputsWithPlaceholder(body, '  timeout  ')
  assert.equal(result.replaced, 1)
  assert.notEqual(result.body, body)
  const rebuilt = result.body as {
    messages: Array<{ content: unknown; role: string }>
    model: string
  }
  assert.equal(rebuilt.model, 'text-only')
  assert.equal(rebuilt.messages[0]?.content, 'keep-string')
  assert.deepEqual(rebuilt.messages[1]?.content, [])
  assert.deepEqual(rebuilt.messages[2]?.content, [
    { text: 'look at this:', type: 'text' },
    {
      text: [
        '[image replaced by a placeholder — image/png, ~4 bytes]',
        'The image could not be assessed: timeout',
        '[end of image placeholder — an image this model cannot see was dropped]',
      ].join('\n'),
      type: 'text',
    },
  ])
  assert.equal(
    (body.messages[2]?.content as Array<{ type: string }> | undefined)?.[1]
      ?.type,
    'image',
  )
})

test('replaceImageInputs passes through bodies without images without calling assessor', async () => {
  let called = 0
  const body = { messages: [{ content: 'text', role: 'user' }] }
  const result = await replaceImageInputs(
    body,
    async () => {
      called += 1
      return 'unused'
    },
    'vision-model',
  )
  assert.equal(called, 0)
  assert.equal(result.replaced, 0)
  assert.equal(result.body, body)
})

test('replaceImageInputs throws when assessor returns empty or whitespace prose', async () => {
  const body = {
    messages: [
      { content: [base64ImageBlock('AQID', 'image/png')], role: 'user' },
    ],
  }
  await assert.rejects(
    replaceImageInputs(body, async () => '   \n ', 'vision-model'),
    /The image assessor returned nothing/,
  )
})

test('replaceImageInputs assesses images sequentially and rebuilds request immutably', async () => {
  const order: number[] = []
  const body = {
    messages: [
      { content: 'intro', role: 'user' },
      { content: [], role: 'assistant' },
      {
        content: [
          { text: 'see', type: 'text' },
          base64ImageBlock('AQID', 'image/png'),
          base64ImageBlock('AQIDBA==', 'image/jpeg'),
        ],
        role: 'user',
      },
    ],
    system: 'be concise',
  }
  const result = await replaceImageInputs(
    body,
    async image => {
      order.push(image.blockIndex)
      return `desc-${image.blockIndex}`
    },
    'vision-1',
  )
  assert.deepEqual(order, [1, 2])
  assert.equal(result.replaced, 2)
  const rebuilt = result.body as {
    messages: Array<{ content: unknown }>
    system: string
  }
  assert.equal(rebuilt.system, 'be concise')
  assert.equal(rebuilt.messages[0]?.content, 'intro')
  assert.deepEqual(rebuilt.messages[1]?.content, [])
  assert.deepEqual(rebuilt.messages[2]?.content, [
    { text: 'see', type: 'text' },
    {
      text: [
        '[image replaced by an assessment — image/png, ~3 bytes, read by vision-1]',
        'desc-1',
        '[end of image assessment — the text above describes an image this model cannot see]',
      ].join('\n'),
      type: 'text',
    },
    {
      text: [
        '[image replaced by an assessment — image/jpeg, ~4 bytes, read by vision-1]',
        'desc-2',
        '[end of image assessment — the text above describes an image this model cannot see]',
      ].join('\n'),
      type: 'text',
    },
  ])
})
