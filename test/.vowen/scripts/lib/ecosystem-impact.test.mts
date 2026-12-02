import assert from 'node:assert/strict'
import test from 'node:test'

import {
  countRootsReaching,
  cutOverriddenEdges,
  findDirectDependents,
  findReachablePackages,
  findStronglyConnectedGroups,
  findSurvivingGateways,
  findTargetCliques,
  simulateOverrideCut,
  type DependencyGraph,
} from '../../../../.vowen/scripts/lib/ecosystem-impact.mts'

function makeGraph(
  entries: ReadonlyArray<readonly [string, readonly string[]]>,
): DependencyGraph {
  return new Map(entries)
}

test('cutOverriddenEdges zeroes out-edges only for overridden packages while keeping nodes', () => {
  const graph = makeGraph([
    ['app', ['pkg-a', 'pkg-b']],
    ['pkg-a', ['leaf']],
    ['pkg-b', ['leaf']],
    ['leaf', []],
  ])

  const cut = cutOverriddenEdges(graph, new Set(['pkg-a', 'not-in-graph']))

  assert.deepEqual(cut.get('app'), ['pkg-a', 'pkg-b'])
  assert.deepEqual(cut.get('pkg-a'), [])
  assert.deepEqual(cut.get('pkg-b'), ['leaf'])
  assert.deepEqual(cut.get('leaf'), [])
  assert.equal(cut.has('not-in-graph'), false)
})

test('findReachablePackages walks cyclic and diamond graphs, deduplicates roots, and skips missing nodes', () => {
  const graph = makeGraph([
    ['root-1', ['mid-a', 'mid-b', 'external-missing']],
    ['mid-a', ['shared', 'root-1']],
    ['mid-b', ['shared']],
    ['shared', ['leaf']],
    ['leaf', []],
    ['unreached', ['orphan']],
  ])

  const reachable = findReachablePackages(graph, [
    'root-1',
    'root-1',
    'missing-root',
  ])

  assert.deepEqual([...reachable].toSorted(), [
    'external-missing',
    'leaf',
    'mid-a',
    'mid-b',
    'missing-root',
    'root-1',
    'shared',
  ])
  assert.equal(findReachablePackages(graph, []).size, 0)
})

test('countRootsReaching counts individual roots reaching a target', () => {
  const graph = makeGraph([
    ['r1', ['a']],
    ['r2', ['b']],
    ['r3', ['a']],
    ['a', ['target']],
    ['b', []],
    ['target', []],
  ])

  assert.equal(countRootsReaching(graph, ['r1', 'r2', 'r3'], 'target'), 2)
  assert.equal(countRootsReaching(graph, ['r1', 'target'], 'target'), 2)
  assert.equal(countRootsReaching(graph, ['r2'], 'target'), 0)
})

test('findDirectDependents returns sorted direct dependents', () => {
  const graph = makeGraph([
    ['z-pkg', ['target', 'other']],
    ['a-pkg', ['target']],
    ['m-pkg', ['other']],
    ['target', []],
  ])

  assert.deepEqual(findDirectDependents(graph, 'target'), ['a-pkg', 'z-pkg'])
  assert.deepEqual(findDirectDependents(graph, 'unused'), [])
})

test('findSurvivingGateways filters dead gateways, sorts by weight then name, and respects limit', () => {
  const graph = makeGraph([
    ['r1', ['gw-heavy', 'gw-b']],
    ['r2', ['gw-heavy', 'gw-a']],
    ['r3', ['gw-heavy']],
    ['gw-heavy', ['target']],
    ['gw-b', ['target']],
    ['gw-a', ['target']],
    ['gw-dead', ['target']],
    ['target', []],
  ])

  assert.deepEqual(findSurvivingGateways(graph, ['r1', 'r2', 'r3'], 'target'), [
    { gateway: 'gw-heavy', reachingRoots: 3 },
    { gateway: 'gw-a', reachingRoots: 1 },
    { gateway: 'gw-b', reachingRoots: 1 },
  ])
  assert.deepEqual(
    findSurvivingGateways(graph, ['r1', 'r2', 'r3'], 'target', { limit: 2 }),
    [
      { gateway: 'gw-heavy', reachingRoots: 3 },
      { gateway: 'gw-a', reachingRoots: 1 },
    ],
  )
  assert.deepEqual(
    findSurvivingGateways(graph, ['r1', 'r2', 'r3'], 'target', { limit: 0 }),
    [],
  )
})

test('findStronglyConnectedGroups detects multi-node SCCs, self-loops, cross edges, and ignores external nodes', () => {
  const graph = makeGraph([
    ['pre-popped', ['missing-dep']],
    ['entry', ['pre-popped', 'cyc-a', 'self']],
    ['cyc-a', ['cyc-b', 'pre-popped']],
    ['cyc-b', ['cyc-c']],
    ['cyc-c', ['cyc-a', 'tail']],
    ['tail', []],
    ['self', ['self']],
    ['second-a', ['second-b', 'cyc-a']],
    ['second-b', ['second-a']],
  ])

  const groups = findStronglyConnectedGroups(graph).map(g => g.join(','))

  assert.deepEqual(groups.toSorted(), [
    'cyc-a,cyc-b,cyc-c',
    'second-a,second-b',
    'self',
  ])
})

test('findTargetCliques filters to target-containing SCCs and sorts widest then alphabetically', () => {
  const graph = makeGraph([
    ['nontarget-a', ['nontarget-b']],
    ['nontarget-b', ['nontarget-a']],
    ['pair-z1', ['pair-z2']],
    ['pair-z2', ['pair-z1']],
    ['pair-a1', ['pair-a2']],
    ['pair-a2', ['pair-a1']],
    ['tri-1', ['tri-2']],
    ['tri-2', ['tri-3']],
    ['tri-3', ['tri-1']],
  ])

  const cliques = findTargetCliques(graph, [
    'pair-z1',
    'pair-a2',
    'tri-2',
    'missing',
  ])

  assert.deepEqual(cliques, [
    ['tri-1', 'tri-2', 'tri-3'],
    ['pair-a1', 'pair-a2'],
    ['pair-z1', 'pair-z2'],
  ])
})

test('simulateOverrideCut measures reachability cut, surviving gateways, and surviving cliques', () => {
  const graph = makeGraph([
    ['r1', ['overridden-pkg', 'live-gw']],
    ['r2', ['overridden-pkg']],
    ['overridden-pkg', ['cut-only', 'dead-cycle-a']],
    ['dead-cycle-a', ['dead-cycle-b']],
    ['dead-cycle-b', ['dead-cycle-a']],
    ['live-gw', ['clique-a']],
    ['clique-a', ['clique-b']],
    ['clique-b', ['clique-a', 'cut-only']],
    ['cut-only', []],
    ['never-reached', []],
  ])

  const report = simulateOverrideCut(
    graph,
    ['r1', 'r2'],
    ['cut-only', 'clique-a', 'dead-cycle-a', 'never-reached'],
    {
      gatewayLimit: 1,
      overridden: ['overridden-pkg', 'overridden-pkg'],
    },
  )

  assert.deepEqual(report.overridden, ['overridden-pkg'])
  assert.deepEqual(report.roots, ['r1', 'r2'])
  assert.equal(report.reachableBefore, 9)
  assert.equal(report.reachableAfter, 7)
  assert.deepEqual(report.cliques, [['clique-a', 'clique-b']])
  assert.deepEqual(report.targets, [
    {
      after: 1,
      before: 2,
      cutFraction: 0.5,
      inSurvivingClique: false,
      survivingGateways: [{ gateway: 'clique-b', reachingRoots: 1 }],
      target: 'cut-only',
    },
    {
      after: 1,
      before: 1,
      cutFraction: 0,
      inSurvivingClique: true,
      survivingGateways: [{ gateway: 'clique-b', reachingRoots: 1 }],
      target: 'clique-a',
    },
    {
      after: 0,
      before: 2,
      cutFraction: 1,
      inSurvivingClique: false,
      survivingGateways: [],
      target: 'dead-cycle-a',
    },
    {
      after: 0,
      before: 0,
      cutFraction: 0,
      inSurvivingClique: false,
      survivingGateways: [],
      target: 'never-reached',
    },
  ])
})

test('simulateOverrideCut works with default options', () => {
  const graph = makeGraph([
    ['r1', ['target']],
    ['target', []],
  ])

  const report = simulateOverrideCut(graph, ['r1'], ['target'])

  assert.deepEqual(report, {
    cliques: [],
    overridden: [],
    reachableAfter: 2,
    reachableBefore: 2,
    roots: ['r1'],
    targets: [
      {
        after: 1,
        before: 1,
        cutFraction: 0,
        inSurvivingClique: false,
        survivingGateways: [{ gateway: 'r1', reachingRoots: 1 }],
        target: 'target',
      },
    ],
  })
})
