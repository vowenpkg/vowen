import assert from 'node:assert/strict'
import test from 'node:test'

import {
  INTERSTITIAL_MARKERS,
  classifyStagedFetch,
  hasPayloadMarkers,
  isCloudflareChallenge,
  looksLikeHtmlBody,
  mapStagedTarball,
  normalizeChallengeText,
  parseStagedPayload,
} from '../../../../../.vowen/scripts/registry/npm/staged-browser-parse.mts'

test('normalizeChallengeText normalizes entities, ellipses, case, and whitespace', () => {
  assert.equal(normalizeChallengeText(''), '')
  assert.equal(
    normalizeChallengeText('  Just&nbsp;a&#160;Moment&#xA0;&hellip;  '),
    'just a moment',
  )
  assert.equal(
    normalizeChallengeText('Checking&#8230;your&#x2026;browser…now....please'),
    'checking your browser now please',
  )
  assert.equal(
    normalizeChallengeText('\u00a0Wait\t..\nfor\u00a0it...'),
    'wait for it',
  )
})

test('hasPayloadMarkers detects JSON payload keys and form inputs', () => {
  assert.equal(hasPayloadMarkers(''), false)
  assert.equal(hasPayloadMarkers('<html><body>hello</body></html>'), false)

  const markers = [
    '{"stagedVersions":{"objects":[]}}',
    '{\\"stagedVersions\\":[]}',
    '{"stagedPublishingEnabled":true}',
    '{"approveURL":"https://www.npmjs.com/approve"}',
    '{"rejectURL":"https://www.npmjs.com/reject"}',
    '{"oidcConnections":[]}',
    '{"oidcPermissionsEnabled":true}',
    '{"canEditPackage":true}',
    '{"publishingAccess":"oidc"}',
    '<input type="text" name="githubEnvironmentName">',
    '<input type="text" name="repositoryName">',
    '<input type="text" name="repositoryOwner">',
    '<input type="text" name="workflowName">',
    '<input type="checkbox" id="oidc-allow-publish">',
    "<input type='checkbox' id='oidc-allow-publish'>",
  ]

  for (const sample of markers) {
    assert.equal(
      hasPayloadMarkers(sample),
      true,
      `expected match for ${sample}`,
    )
  }
})

test('isCloudflareChallenge classifies interstitials, ambient markers, and payload overrides', () => {
  assert.equal(isCloudflareChallenge(''), false)
  assert.equal(isCloudflareChallenge('{"ok":true}'), false)

  // Payload markers override challenge copy, scaffold, and ambient markers.
  assert.equal(
    isCloudflareChallenge(
      '<html>cf-browser-verification Just a moment... "stagedVersions":{}</html>',
    ),
    false,
  )

  // Decisive scaffold tokens.
  for (const token of [
    '<div class="cf-browser-verification"></div>',
    '<div id="cf-challenge-running"></div>',
    '<script>window._cf_chl_opt={}</script>',
    '<div class="cf-chl-widget"></div>',
  ]) {
    assert.equal(isCloudflareChallenge(token), true)
  }

  // Normalized copy markers.
  for (const marker of INTERSTITIAL_MARKERS) {
    assert.equal(
      isCloudflareChallenge(`<p>${marker.toUpperCase()}&hellip;</p>`),
      true,
    )
  }

  // Ambient markers count only without served-page markers.
  const ambient = '<script src="/cdn-cgi/challenge-platform/h/b/"></script>'
  const turnstile =
    '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>'
  assert.equal(isCloudflareChallenge(ambient), true)
  assert.equal(isCloudflareChallenge(turnstile), true)

  for (const served of [
    '<div id="github-repoInfo"></div>',
    '<span>Trusted Publisher</span>',
    '<span>Trusted publishing</span>',
    'const x = publishingAccess',
    '<h2>Publishing access</h2>',
    '{"trustedPublisher":{}}',
    '<div id="app"></div>',
    '<script id="__NEXT_DATA__">{}</script>',
    '<div id="root"></div>',
  ]) {
    assert.equal(isCloudflareChallenge(`${ambient}${served}`), false)
  }
})

test('looksLikeHtmlBody identifies HTML document tags with optional leading whitespace', () => {
  assert.equal(looksLikeHtmlBody('  <!DOCTYPE html><html></html>'), true)
  assert.equal(looksLikeHtmlBody('\n<html><body></body></html>'), true)
  assert.equal(looksLikeHtmlBody('<HEAD><title>x</title></HEAD>'), true)
  assert.equal(looksLikeHtmlBody('<body>hi</body>'), true)
  assert.equal(looksLikeHtmlBody('<title>npm</title>'), true)

  assert.equal(looksLikeHtmlBody(''), false)
  assert.equal(looksLikeHtmlBody('{"stagedVersions":{}}'), false)
  assert.equal(looksLikeHtmlBody('<div>fragment</div>'), false)
})

test('classifyStagedFetch prioritizes payload markers, challenges/HTML, auth, and errors', () => {
  assert.equal(classifyStagedFetch({ status: 200 }), 'ok')
  assert.equal(classifyStagedFetch({ status: 401 }), 'auth')
  assert.equal(classifyStagedFetch({ status: 403 }), 'auth')
  assert.equal(classifyStagedFetch({ status: 500 }), 'error')

  assert.equal(
    classifyStagedFetch({
      body: '<!doctype html><html><body>Just a moment...</body></html>',
      status: 403,
    }),
    'challenge',
  )
  assert.equal(
    classifyStagedFetch({
      body: '<html><body>Unexpected HTML</body></html>',
      status: 200,
    }),
    'challenge',
  )
  assert.equal(
    classifyStagedFetch({
      body: 'Just a moment...',
      status: 503,
    }),
    'challenge',
  )

  // HTML carrying payload markers is never classified as a challenge.
  assert.equal(
    classifyStagedFetch({
      body: '<html><body>{"stagedVersions":{}}</body></html>',
      status: 200,
    }),
    'ok',
  )
  assert.equal(
    classifyStagedFetch({
      body: '<html><body>{"stagedVersions":{}}</body></html>',
      status: 401,
    }),
    'auth',
  )
  assert.equal(
    classifyStagedFetch({
      body: '<html><body>{"stagedVersions":{}}</body></html>',
      status: 502,
    }),
    'error',
  )
})

test('mapStagedTarball reads primary and fallback fields defensively', () => {
  assert.deepEqual(
    mapStagedTarball({
      dateStaged: '2026-01-01T00:00:00Z',
      stageId: 'stg-1',
      packageName: '@vowen/core',
      shasum: 'abc123',
      tag: 'latest',
      stagedBy: { tarballUrl: 'https://registry.npmjs.org/t1.tgz' },
      version: '1.2.3',
    }),
    {
      createdAt: '2026-01-01T00:00:00Z',
      id: 'stg-1',
      packageName: '@vowen/core',
      shasum: 'abc123',
      tag: 'latest',
      tarballUrl: 'https://registry.npmjs.org/t1.tgz',
      version: '1.2.3',
    },
  )

  assert.deepEqual(
    mapStagedTarball({
      createdAt: '2026-01-02T00:00:00Z',
      id: 'stg-2',
      name: 'vowen',
      stagedBy: 'not-an-object',
      tarballUrl: 'https://registry.npmjs.org/t2.tgz',
      version: '2.0.0',
    }),
    {
      createdAt: '2026-01-02T00:00:00Z',
      id: 'stg-2',
      packageName: 'vowen',
      shasum: undefined,
      tag: undefined,
      tarballUrl: 'https://registry.npmjs.org/t2.tgz',
      version: '2.0.0',
    },
  )

  assert.deepEqual(
    mapStagedTarball({
      created: '2026-01-03T00:00:00Z',
      tarball: 'https://registry.npmjs.org/t3.tgz',
      packageName: '',
      version: 123,
    }),
    {
      createdAt: '2026-01-03T00:00:00Z',
      id: '',
      packageName: '',
      shasum: undefined,
      tag: undefined,
      tarballUrl: 'https://registry.npmjs.org/t3.tgz',
      version: '',
    },
  )

  assert.deepEqual(mapStagedTarball({}), {
    createdAt: undefined,
    id: '',
    packageName: '',
    shasum: undefined,
    tag: undefined,
    tarballUrl: undefined,
    version: '',
  })
})

test('parseStagedPayload parses envelope, applies package filter, and rejects HTML or invalid JSON', () => {
  assert.throws(
    () => parseStagedPayload('<!doctype html><html><body>oops</body></html>'),
    /staged-packages read got HTML where JSON was expected/,
  )

  assert.throws(() => parseStagedPayload('{not-json'), SyntaxError)

  const body = JSON.stringify({
    approveURL: 'https://www.npmjs.com/approve',
    rejectURL: 'https://www.npmjs.com/reject',
    stagedVersions: {
      objects: [
        {
          stageId: 's1',
          packageName: '@vowen/cli',
          version: '1.0.0',
        },
        {
          stageId: 's2',
          packageName: '@other/lib',
          version: '0.5.0',
        },
      ],
      total: 5,
    },
  })

  assert.deepEqual(parseStagedPayload(body), {
    approveUrl: 'https://www.npmjs.com/approve',
    rejectUrl: 'https://www.npmjs.com/reject',
    tarballs: [
      {
        createdAt: undefined,
        id: 's1',
        packageName: '@vowen/cli',
        shasum: undefined,
        tag: undefined,
        tarballUrl: undefined,
        version: '1.0.0',
      },
      {
        createdAt: undefined,
        id: 's2',
        packageName: '@other/lib',
        shasum: undefined,
        tag: undefined,
        tarballUrl: undefined,
        version: '0.5.0',
      },
    ],
    total: 5,
  })

  assert.deepEqual(parseStagedPayload(body, '  @VOWEN/  '), {
    approveUrl: 'https://www.npmjs.com/approve',
    rejectUrl: 'https://www.npmjs.com/reject',
    tarballs: [
      {
        createdAt: undefined,
        id: 's1',
        packageName: '@vowen/cli',
        shasum: undefined,
        tag: undefined,
        tarballUrl: undefined,
        version: '1.0.0',
      },
    ],
    total: 5,
  })

  assert.deepEqual(parseStagedPayload('{}', '   '), {
    approveUrl: '',
    rejectUrl: '',
    tarballs: [],
    total: 0,
  })

  assert.deepEqual(
    parseStagedPayload(
      JSON.stringify({
        stagedVersions: {
          objects: [{ id: 's3', name: 'pkg', version: '0.1.0' }],
          total: 'ignored',
        },
      }),
    ),
    {
      approveUrl: '',
      rejectUrl: '',
      tarballs: [
        {
          createdAt: undefined,
          id: 's3',
          packageName: 'pkg',
          shasum: undefined,
          tag: undefined,
          tarballUrl: undefined,
          version: '0.1.0',
        },
      ],
      total: 1,
    },
  )
})
