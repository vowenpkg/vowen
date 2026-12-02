import assert from 'node:assert/strict'
import test from 'node:test'

import {
  repoBeginMarker,
  repoEndMarker,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/vowen/markers.mts'
import { spliceVowenOwnedCutouts } from '../../../../.vowen/scripts/fs/hybrid-cutouts.mts'

test('spliceVowenOwnedCutouts replaces vowen region and preserves repo region and unlabelled lines', () => {
  const target = [
    '# <vowen>',
    'old vowen line',
    '# </vowen>',
    repoBeginMarker('hash'),
    'repo line 1',
    repoEndMarker('hash'),
    'trailing custom line',
  ].join('\n')

  const canonical = [
    '# <vowen>',
    '',
    'new vowen line 1',
    'new vowen line 2',
    '',
    '# </vowen>',
  ].join('\n')

  assert.equal(
    spliceVowenOwnedCutouts(target, canonical),
    [
      'new vowen line 1',
      'new vowen line 2',
      repoBeginMarker('hash'),
      'repo line 1',
      'trailing custom line',
      repoEndMarker('hash'),
      '',
    ].join('\n'),
  )
})

test('spliceVowenOwnedCutouts extracts repo regions when target has no vowen regions', () => {
  const target = [
    'ignored header',
    repoBeginMarker('hash'),
    '',
    'kept repo body',
    '  ',
    repoEndMarker('hash'),
    'ignored footer',
  ].join('\r\n')

  const canonical = [
    'canonical header',
    repoBeginMarker('hash'),
    'placeholder',
    repoEndMarker('hash'),
    'canonical footer',
  ].join('\r\n')

  assert.equal(
    spliceVowenOwnedCutouts(target, canonical),
    [
      'canonical header',
      'canonical footer',
      repoBeginMarker('hash'),
      'kept repo body',
      repoEndMarker('hash'),
      '',
    ].join('\n'),
  )
})

test('spliceVowenOwnedCutouts treats bare target and bare canonical as repo and vowen bodies', () => {
  const target = '\n  \nplain target line\n\n'
  const canonical = '\n  \nplain canonical line\n  \n'

  assert.equal(
    spliceVowenOwnedCutouts(target, canonical),
    [
      'plain canonical line',
      repoBeginMarker('hash'),
      'plain target line',
      repoEndMarker('hash'),
      '',
    ].join('\n'),
  )
})
