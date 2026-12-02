import assert from 'node:assert/strict'
import test from 'node:test'

import { buildPlanningPageUpdate } from '../../../../../.vowen/scripts/notion/planning/edits.mts'

const PAGE_ID_COMPACT = '0123456789abcdef0123456789abcdef'
const PAGE_ID_HYPHENATED = '01234567-89ab-cdef-0123-456789abcdef'
const PERSON_URL = 'user://11111111-2222-3333-4444-555555555555'
const OTHER_URL = 'user://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

test('buildPlanningPageUpdate updates both Status and Plan for the week sections', () => {
  const snapshot = [
    '<page url="https://app.notion.com/p">',
    '<content>',
    '## Status updates (5 min)',
    '',
    '<ul>',
    `<li data-id="1"><mention url="${PERSON_URL}" />`,
    '',
    '- Old status<ul><li>Nested detail</li></ul>',
    '</li>',
    `<li><mention url="${OTHER_URL}">@Other</mention>`,
    '',
    '- Other person status',
    '</li>',
    '</ul>',
    '',
    '<h2 class="heading">',
    '  Plan for the week (10 min)',
    '</h2>',
    '',
    '<ul>',
    `<li><mention url="${PERSON_URL}">@Me</mention>`,
    '',
    '- Old plan',
    '</li>',
    '</ul>',
    '</content>',
    '</page>',
  ].join('\n')

  const result = buildPlanningPageUpdate({
    pageId: PAGE_ID_HYPHENATED,
    personUrl: PERSON_URL,
    snapshot,
    status: '  - Updated status  ',
    plan: '- Updated plan',
  })

  assert.equal(result.page_id, PAGE_ID_HYPHENATED)
  assert.equal(result.command, 'update_content')
  assert.equal(result.content_updates.length, 2)
  assert.match(result.content_updates[0]!.old_str, /Old status/)
  assert.match(
    result.content_updates[0]!.new_str,
    new RegExp(
      `<li data-id="1"><mention url="${PERSON_URL}" />\\n\\n- Updated status\\n</li>`,
    ),
  )
  assert.match(result.content_updates[0]!.new_str, /Other person status/)
  assert.match(result.content_updates[1]!.old_str, /Old plan/)
  assert.match(
    result.content_updates[1]!.new_str,
    new RegExp(
      `<li><mention url="${PERSON_URL}">@Me</mention>\\n\\n- Updated plan\\n</li>`,
    ),
  )
})

test('buildPlanningPageUpdate handles raw snapshots, masked headings/tags, blank replacements, and no-op edits', () => {
  const snapshot = [
    '<!--',
    '## Status',
    '<li>unclosed in comment',
    '-->',
    '  ```md',
    '  ## Plan for the week',
    '  <li>ignored in fence',
    '  ```',
    '  ~~~txt',
    '  ## Status',
    '  ~~~',
    '## Status',
    '',
    `<li><mention url="${PERSON_URL}" />`,
    '',
    '- Already current',
    '</li>',
    '<li>Plain item without mention</li>',
    '',
    '## Plan for the week',
    '',
    `<li><mention url="${PERSON_URL}" />`,
    '',
    '- Old plan',
    '</li>',
  ].join('\n')

  const noOpStatus = buildPlanningPageUpdate({
    pageId: PAGE_ID_COMPACT,
    personUrl: PERSON_URL,
    snapshot,
    status: '- Already current',
    plan: '   ',
  })
  assert.deepEqual(noOpStatus, {
    page_id: PAGE_ID_COMPACT,
    command: 'update_content',
    content_updates: [],
  })

  const planOnly = buildPlanningPageUpdate({
    pageId: PAGE_ID_COMPACT,
    personUrl: PERSON_URL,
    snapshot,
    status: '',
    plan: '- New plan',
  })
  assert.equal(planOnly.content_updates.length, 1)
  assert.match(planOnly.content_updates[0]!.new_str, /- New plan/)
})

test('buildPlanningPageUpdate rejects invalid identities and incomplete snapshots', () => {
  const validSnapshot = `## Status\n<li><mention url="${PERSON_URL}" />\n\n- A\n</li>`

  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: 'not-a-uuid',
        personUrl: PERSON_URL,
        snapshot: validSnapshot,
        status: '- B',
        plan: '',
      }),
    /Invalid planning page or person identity/,
  )

  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: PAGE_ID_COMPACT,
        personUrl: `user://${PAGE_ID_COMPACT}`,
        snapshot: validSnapshot,
        status: '- B',
        plan: '',
      }),
    /Invalid planning page or person identity/,
  )

  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: PAGE_ID_COMPACT,
        personUrl: PERSON_URL,
        snapshot: `${validSnapshot}\n<unknown />`,
        status: '- B',
        plan: '',
      }),
    /Incomplete planning snapshot/,
  )

  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: PAGE_ID_COMPACT,
        personUrl: PERSON_URL,
        snapshot: '<page truncated="true"></page>',
        status: '- B',
        plan: '',
      }),
    /Incomplete planning snapshot/,
  )
})

test('buildPlanningPageUpdate rejects missing/ambiguous headings, malformed lists, and protected blocks', () => {
  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: PAGE_ID_COMPACT,
        personUrl: PERSON_URL,
        snapshot: '## Other section\n<p>Hello</p>',
        status: '- B',
        plan: '',
      }),
    /Missing or ambiguous planning heading/,
  )

  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: PAGE_ID_COMPACT,
        personUrl: PERSON_URL,
        snapshot: [
          '## Status',
          `<li><mention url="${PERSON_URL}" /></li>`,
          '## Status updates',
          `<li><mention url="${PERSON_URL}" /></li>`,
        ].join('\n'),
        status: '- B',
        plan: '',
      }),
    /Missing or ambiguous planning heading/,
  )

  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: PAGE_ID_COMPACT,
        personUrl: PERSON_URL,
        snapshot: '## Status\n</li>',
        status: '- B',
        plan: '',
      }),
    /Unbalanced list in planning snapshot/,
  )

  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: PAGE_ID_COMPACT,
        personUrl: PERSON_URL,
        snapshot: `## Status\n<li><mention url="${PERSON_URL}" />`,
        status: '- B',
        plan: '',
      }),
    /Expected one named list item in planning section; found 0/,
  )

  assert.throws(
    () =>
      buildPlanningPageUpdate({
        pageId: PAGE_ID_COMPACT,
        personUrl: PERSON_URL,
        snapshot: [
          '## Status',
          `<li><mention url="${PERSON_URL}" />\n- One\n</li>`,
          `<li><mention url="${PERSON_URL}" />\n- Two\n</li>`,
        ].join('\n'),
        status: '- B',
        plan: '',
      }),
    /Expected one named list item in planning section; found 2/,
  )

  for (const tag of [
    'page',
    'database',
    'folder',
    'synced-block',
    'synced-block-reference',
    'meeting-notes',
    'custom-block',
  ]) {
    assert.throws(
      () =>
        buildPlanningPageUpdate({
          pageId: PAGE_ID_COMPACT,
          personUrl: PERSON_URL,
          snapshot: `## Status\n<li><mention url="${PERSON_URL}" />\n<${tag} />\n</li>`,
          status: '- B',
          plan: '',
        }),
      /Protected blocks in named planning section/,
    )
  }
})
