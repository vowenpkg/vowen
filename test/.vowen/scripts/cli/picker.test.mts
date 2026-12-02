import assert from 'node:assert/strict'
import test from 'node:test'

import {
  defaultSuffix,
  escapeHtml,
  renderPickerLines,
  renderPromptChoices,
  renderSelect,
  selectedIdOf,
  type PickerGroup,
} from '../../../../.vowen/scripts/cli/picker.mts'

function sampleGroup(): PickerGroup {
  return {
    choices: [
      {
        id: 'alpha<1>',
        isDefault: true,
        label: 'Alpha & "One"',
        note: "fast 'model'",
        selected: false,
      },
      {
        id: 'beta',
        isDefault: false,
        label: 'Beta',
        note: '',
        selected: true,
      },
    ],
    name: 'model<choice>',
    title: 'Pick & "Choose"',
  }
}

test('escapeHtml escapes &, <, >, ", and \'', () => {
  assert.equal(
    escapeHtml(`<a href="x" title='y'>&</a>`),
    '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
  )
  assert.equal(escapeHtml('plain text'), 'plain text')
})

test('defaultSuffix marks only the default choice', () => {
  const [first, second] = sampleGroup().choices
  assert.equal(defaultSuffix(first!), ' (vowen default)')
  assert.equal(defaultSuffix(second!), '')
})

test('renderSelect escapes group metadata and renders options with selected/default/note', () => {
  const html = renderSelect(sampleGroup())
  assert.equal(
    html,
    [
      '<label class="picker" for="model&lt;choice&gt;">',
      '  <span class="picker-title">Pick &amp; &quot;Choose&quot;</span>',
      '  <select id="model&lt;choice&gt;" name="model&lt;choice&gt;">',
      '    <option value="alpha&lt;1&gt;">Alpha &amp; &quot;One&quot; (vowen default) - fast &#39;model&#39;</option>',
      '    <option value="beta" selected>Beta</option>',
      '  </select>',
      '</label>',
    ].join('\n'),
  )

  const empty = renderSelect({ choices: [], name: 'empty', title: 'Empty' })
  assert.equal(
    empty,
    [
      '<label class="picker" for="empty">',
      '  <span class="picker-title">Empty</span>',
      '  <select id="empty" name="empty">',
      '  </select>',
      '</label>',
    ].join('\n'),
  )
})

test('renderPickerLines marks selected row and includes default suffix and optional note', () => {
  assert.deepEqual(renderPickerLines(sampleGroup()), [
    'Pick & "Choose":',
    '    Alpha & "One" (vowen default) - fast \'model\'',
    '  * Beta',
  ])
})

test('renderPromptChoices omits selection marker and keeps default suffix and description', () => {
  assert.deepEqual(renderPromptChoices(sampleGroup()), [
    {
      description: "fast 'model'",
      name: 'Alpha & "One" (vowen default)',
      value: 'alpha<1>',
    },
    {
      description: '',
      name: 'Beta',
      value: 'beta',
    },
  ])
})

test('selectedIdOf returns the selected choice id or undefined', () => {
  assert.equal(selectedIdOf(sampleGroup()), 'beta')
  assert.equal(
    selectedIdOf({
      choices: [
        {
          id: 'only',
          isDefault: true,
          label: 'Only',
          note: '',
          selected: false,
        },
      ],
      name: 'none',
      title: 'None',
    }),
    undefined,
  )
  assert.equal(
    selectedIdOf({ choices: [], name: 'empty', title: 'Empty' }),
    undefined,
  )
})
