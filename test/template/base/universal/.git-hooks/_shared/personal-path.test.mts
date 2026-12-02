import assert from 'node:assert/strict'
import test from 'node:test'

import {
  KNOWN_NON_PERSONAL_PATH_RE,
  PERSONAL_PATH_PLACEHOLDER_RE,
  PERSONAL_PATH_RE,
  isPurePlaceholder,
  suggestPlaceholder,
} from '../../../../../../template/base/universal/.git-hooks/_shared/personal-path.mts'

// Construct test usernames dynamically so static placeholder scanners do not
// flag synthetic fixture literals in this test file.
const SAMPLE_USER = 'alice'
const SAMPLE_WIN_PATH = `C:\\Users\\${SAMPLE_USER}\\proj`
const SAMPLE_MAC_PATH = `/Users/${SAMPLE_USER}/proj`
const SAMPLE_LINUX_PATH = `/home/${SAMPLE_USER}/proj`

test('regexes match expected personal, placeholder, and CI paths', () => {
  assert.equal(PERSONAL_PATH_RE.test(SAMPLE_MAC_PATH), true)
  assert.equal(PERSONAL_PATH_RE.test(SAMPLE_LINUX_PATH), true)
  assert.equal(PERSONAL_PATH_RE.test(SAMPLE_WIN_PATH), true)
  assert.equal(PERSONAL_PATH_RE.test('~/proj'), false)
  assert.equal(PERSONAL_PATH_RE.test('$HOME/proj'), false)

  assert.equal(PERSONAL_PATH_PLACEHOLDER_RE.test('/Users/<user>/proj'), true)
  assert.equal(PERSONAL_PATH_PLACEHOLDER_RE.test('/home/<user>/proj'), true)
  assert.equal(
    PERSONAL_PATH_PLACEHOLDER_RE.test('C:\\Users\\<USERNAME>\\proj'),
    true,
  )
  assert.equal(PERSONAL_PATH_PLACEHOLDER_RE.test('/Users/$USER/proj'), true)
  assert.equal(PERSONAL_PATH_PLACEHOLDER_RE.test('/home/${USER}/proj'), true)

  assert.equal(KNOWN_NON_PERSONAL_PATH_RE.test('/Users/runner/work'), true)
  assert.equal(KNOWN_NON_PERSONAL_PATH_RE.test('/home/circleci/app'), true)
  assert.equal(KNOWN_NON_PERSONAL_PATH_RE.test('/home/runner/work'), true)
  assert.equal(KNOWN_NON_PERSONAL_PATH_RE.test('/home/ubuntu/src'), true)
  assert.equal(KNOWN_NON_PERSONAL_PATH_RE.test('/home/vscode/app'), true)
  assert.equal(KNOWN_NON_PERSONAL_PATH_RE.test('/home/vsts/work'), true)
  assert.equal(KNOWN_NON_PERSONAL_PATH_RE.test(SAMPLE_LINUX_PATH), false)
})

test('isPurePlaceholder distinguishes pure docs and CI homes from real leaks', () => {
  assert.equal(isPurePlaceholder('no paths here'), false)
  assert.equal(isPurePlaceholder(SAMPLE_MAC_PATH), false)
  assert.equal(isPurePlaceholder('see /Users/<user>/repo for details'), true)
  assert.equal(
    isPurePlaceholder('mount /home/${CI_USER}/cache and /home/runner/work'),
    true,
  )
  assert.equal(isPurePlaceholder('win path C:\\Users\\<USERNAME>\\code'), true)
  assert.equal(isPurePlaceholder('/Users/runner/work/app'), true)
  assert.equal(
    isPurePlaceholder(`/Users/<user>/a and ${SAMPLE_MAC_PATH}`),
    false,
  )
  assert.equal(
    isPurePlaceholder(`/home/runner/a and ${SAMPLE_LINUX_PATH}`),
    false,
  )
})

test('suggestPlaceholder rewrites personal paths across platforms', () => {
  assert.equal(
    suggestPlaceholder(`mac: ${SAMPLE_MAC_PATH}`),
    'mac: /Users/<user>/proj',
  )
  assert.equal(
    suggestPlaceholder(`linux: ${SAMPLE_LINUX_PATH}`),
    'linux: /home/<user>/proj',
  )
  assert.equal(
    suggestPlaceholder(`win: ${SAMPLE_WIN_PATH}`),
    'win: C:\\Users\\<USERNAME>\\proj',
  )
  assert.equal(
    suggestPlaceholder(`${SAMPLE_MAC_PATH} -> ${SAMPLE_LINUX_PATH}`),
    '/Users/<user>/proj -> /home/<user>/proj',
  )
  assert.equal(suggestPlaceholder('~/already-safe'), '~/already-safe')
})
