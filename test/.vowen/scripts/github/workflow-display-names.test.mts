import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CASING_EXCEPTIONS,
  canonicalDisplayName,
  displayNameViolation,
  isWorkflowIcon,
  jobDisplayNameViolation,
  matrixDisplayNameViolation,
  runDisplayNameViolation,
  sentenceCaseLabel,
  splitDisplayName,
  startsWithEmoji,
  stepDisplayNameViolation,
  workflowFilenameForDisplayName,
} from '../../../../.vowen/scripts/github/workflow-display-names.mts'

test('CASING_EXCEPTIONS and casingException preserve expected spellings', () => {
  assert.ok(CASING_EXCEPTIONS.includes('GitHub'))
  assert.ok(CASING_EXCEPTIONS.includes('macOS'))
  assert.equal(
    sentenceCaseLabel('check github on macos with node.js'),
    'Check GitHub on macOS with Node.js',
  )
  assert.equal(sentenceCaseLabel('Run Unmatched Words'), 'Run unmatched words')
  assert.equal(
    sentenceCaseLabel('${{ matrix.os }} run c++ tests'),
    '${{ matrix.os }} Run C++ tests',
  )
})

test('emoji helpers detect workflow icons and split display names', () => {
  assert.equal(isWorkflowIcon('🚀'), true)
  assert.equal(isWorkflowIcon('✅'), false)
  assert.equal(isWorkflowIcon('🚀🧪'), false)
  assert.equal(isWorkflowIcon('a'), false)
  assert.equal(isWorkflowIcon(''), false)

  assert.equal(startsWithEmoji('🚀 Build'), true)
  assert.equal(startsWithEmoji('ci: build'), false)
  assert.equal(startsWithEmoji(''), false)

  assert.deepEqual(splitDisplayName('   '), { emoji: '', words: [] })
  assert.deepEqual(splitDisplayName('🚀  build   app '), {
    emoji: '🚀',
    words: ['build', 'app'],
  })
  assert.deepEqual(splitDisplayName('  build app '), {
    emoji: '',
    words: ['build', 'app'],
  })
})

test('canonicalDisplayName, displayNameViolation, and workflowFilenameForDisplayName', () => {
  assert.equal(canonicalDisplayName('  CI:   Run   Tests  '), 'ci: run tests')
  assert.equal(displayNameViolation('ci: run tests'), undefined)
  assert.equal(
    displayNameViolation('CI: run tests'),
    'requires lowercase <type>: <description> form without emoji',
  )
  assert.equal(
    displayNameViolation('🚀 ci: run tests'),
    'requires lowercase <type>: <description> form without emoji',
  )
  assert.equal(
    displayNameViolation('ci: run  tests'),
    'not canonical; expected ci: run tests',
  )
  assert.equal(
    displayNameViolation('ci: run tests '),
    'not canonical; expected ci: run tests',
  )
  assert.equal(
    workflowFilenameForDisplayName('ci: run unit tests'),
    'ci-run-unit-tests.yml',
  )
})

test('jobDisplayNameViolation enforces sentence case, ASCII start, whitespace, and no emoji', () => {
  assert.equal(jobDisplayNameViolation('Run unit tests'), undefined)
  assert.equal(
    jobDisplayNameViolation('Build on macOS (${{ matrix.os }})'),
    undefined,
  )
  assert.equal(
    jobDisplayNameViolation(123),
    'requires an explicit name starting with a capital letter',
  )
  assert.equal(
    jobDisplayNameViolation('run tests'),
    'requires an explicit name starting with a capital letter',
  )
  assert.equal(
    jobDisplayNameViolation('Run 🚀 tests'),
    'must not contain emojis or emoji sequence components',
  )
  assert.equal(
    jobDisplayNameViolation('Flag 🇺🇸'),
    'must not contain emojis or emoji sequence components',
  )
  assert.equal(
    jobDisplayNameViolation('Run tests '),
    'must not contain outer whitespace or line breaks',
  )
  assert.equal(
    jobDisplayNameViolation('Run\ttests'),
    'must not contain outer whitespace or line breaks',
  )
  assert.equal(
    jobDisplayNameViolation('Run Tests'),
    'must use sentence case; expected Run tests',
  )
})

test('runDisplayNameViolation validates string, forbids hashes/UUIDs, and checks format/literal labels', () => {
  assert.equal(
    runDisplayNameViolation(null),
    'requires an explicit string run name',
  )
  assert.equal(
    runDisplayNameViolation('ci: ${{ github.sha }}'),
    'must use a compact revision label without request UUIDs or full hashes',
  )
  assert.equal(
    runDisplayNameViolation('ci: 0123456789abcdef0123456789abcdef01234567'),
    'must use a compact revision label without request UUIDs or full hashes',
  )
  assert.equal(
    runDisplayNameViolation('ci: 123e4567-e89b-12d3-a456-426614174000'),
    'must use a compact revision label without request UUIDs or full hashes',
  )
  assert.equal(
    runDisplayNameViolation('${{ inputs.label }}'),
    'requires a literal label or a format label before dynamic values',
  )
  assert.equal(
    runDisplayNameViolation("${{ format('CI: Bad', inputs.env) }}"),
    'requires a lowercase <type>: <description> label',
  )
  assert.equal(
    runDisplayNameViolation("${{ format('ci: deploy {0}', inputs.env) }}"),
    undefined,
  )
  assert.equal(
    runDisplayNameViolation('ci: build ${{ github.ref_name }}'),
    undefined,
  )
  assert.equal(
    runDisplayNameViolation('Build app'),
    'requires a lowercase <type>: <description> label',
  )
})

test('stepDisplayNameViolation and matrixDisplayNameViolation validate length, setup-and-install, and matrix dims', () => {
  assert.equal(
    stepDisplayNameViolation('run step'),
    'requires an explicit name starting with a capital letter',
  )
  assert.equal(
    stepDisplayNameViolation('Install deps', {
      uses: './.github/actions/vowen/setup-and-install',
    }),
    'must name setup-and-install steps Set up and install',
  )
  assert.equal(
    stepDisplayNameViolation('Set up and install', {
      uses: './.github/actions/vowen/setup-and-install',
    }),
    undefined,
  )
  assert.equal(
    stepDisplayNameViolation(`Run ${'a'.repeat(65)}`),
    'must keep its literal label within 64 characters',
  )
  assert.equal(
    stepDisplayNameViolation(
      `Run ${'a'.repeat(50)} \${{ '${'x'.repeat(30)}' }}`,
    ),
    undefined,
  )

  assert.equal(
    matrixDisplayNameViolation(undefined),
    'requires an explicit target label',
  )
  assert.equal(matrixDisplayNameViolation('Run tests'), undefined)
  assert.equal(matrixDisplayNameViolation('Test (${{ matrix.os }})'), undefined)
  assert.equal(
    matrixDisplayNameViolation('Test ${{ matrix.os }}'),
    'must display explicit matrix dimensions in parentheses',
  )
})
