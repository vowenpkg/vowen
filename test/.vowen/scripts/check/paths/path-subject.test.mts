import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createPathSubjectFacts,
  hasPathSubjectEvidence,
  isKnownPathCall,
  isPathSubject,
  isPathSubjectNormalized,
} from '../../../../../.vowen/scripts/check/paths/path-subject.mts'

test('createPathSubjectFacts returns a null-prototype facts container', () => {
  const facts = createPathSubjectFacts()
  assert.equal(Object.getPrototypeOf(facts), null)
  assert.deepEqual(facts.normalizedAssignments, [])
  assert.deepEqual(facts.normalizedCalls, [])
  assert.deepEqual(facts.pathEvidence, [])
  assert.deepEqual(facts.resets, [])
})

test('hasPathSubjectEvidence respects generation reset boundaries', () => {
  const facts = createPathSubjectFacts()
  assert.equal(hasPathSubjectEvidence(facts, 50), false)

  facts.pathEvidence.push(10, 60, 120)
  facts.resets.push(20, 40, 80, 100)

  // At position 50: bounds are [40, 80) -> evidence at 60 is within bounds.
  assert.equal(hasPathSubjectEvidence(facts, 50), true)

  // At position 30: bounds are [20, 40) -> no evidence in [20, 40).
  assert.equal(hasPathSubjectEvidence(facts, 30), false)

  // At position 90: bounds are [80, 100) -> no evidence in [80, 100).
  assert.equal(hasPathSubjectEvidence(facts, 90), false)

  // At position 110: bounds are [100, Infinity) -> evidence at 120 is in bounds.
  assert.equal(hasPathSubjectEvidence(facts, 110), true)

  // Exact reset boundary (position === reset) opens the new generation.
  assert.equal(hasPathSubjectEvidence(facts, 40), true)
})

test('isPathSubjectNormalized checks assignments and nearby calls within generation bounds', () => {
  const facts = createPathSubjectFacts()
  facts.resets.push(10, 100)
  facts.normalizedAssignments.push(5, 50)
  facts.normalizedCalls.push(
    { position: 20, proximity: 100 },
    { position: 110, proximity: 200 },
  )

  // Assignment at 50 is inside [10, 100) and <= position 60.
  assert.equal(isPathSubjectNormalized(facts, 60, 200), true)

  // Position 40 is before assignment 50, and call at 20 has proximity diff > 20.
  assert.equal(isPathSubjectNormalized(facts, 40, 121), false)

  // Call at 20 matches when proximity diff <= 20.
  assert.equal(isPathSubjectNormalized(facts, 40, 120), true)

  // Before first reset: assignment at 5 is in [-1, 10).
  assert.equal(isPathSubjectNormalized(facts, 8, 50), true)

  // After reset 100: earlier assignment/call do not leak; call at 110 applies at 120.
  assert.equal(isPathSubjectNormalized(facts, 105, 100), false)
  assert.equal(isPathSubjectNormalized(facts, 120, 210), true)
})

test('isKnownPathCall identifies node:path and node:url path functions', () => {
  for (const fn of [
    'basename',
    'dirname',
    'extname',
    'join',
    'normalize',
    'relative',
    'resolve',
  ]) {
    assert.equal(isKnownPathCall(fn, 'node:path'), true)
  }
  assert.equal(isKnownPathCall('sep', 'node:path'), false)
  assert.equal(isKnownPathCall('fileURLToPath', 'node:url'), true)
  assert.equal(isKnownPathCall('pathToFileURL', 'node:url'), false)
})

test('isPathSubject matches path identifier names and provenance option', () => {
  for (const name of [
    'path',
    'file_path',
    'absDir',
    'targetFile',
    'outputPath',
    'src_root',
    'rel',
    'entry',
    'cwd',
  ]) {
    assert.equal(isPathSubject(name), true, `Expected path subject: ${name}`)
  }

  assert.equal(isPathSubject('count'), false)
  assert.equal(isPathSubject('count', { hasPathProvenance: false }), false)
  assert.equal(isPathSubject('count', { hasPathProvenance: true }), true)
})
