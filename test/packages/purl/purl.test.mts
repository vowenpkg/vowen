import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  PackageURL,
  PURL_TYPE,
  PurlBuilder,
  PurlError,
  PurlInjectionError,
  PurlQualifierNames,
  UrlConverter,
  Vers,
  comparePurls,
  compareSemver,
  containsInjectionCharacters,
  createMatcher,
  equalsPurls,
  findInjectionCharCode,
  formatInjectionChar,
  gitDepToPurl,
  isResolvableVersion,
  matchesPurl,
  ownerRepoFromGitUrl,
  parseNpmSpecifier,
  splitPurlPackageName,
  stringifyPurl,
} from '../../../packages/purl/index.mts'

describe('@vowen/purl PackageURL & PurlBuilder', () => {
  it('parses, normalizes, and stringifies spec-compliant PURLs across ecosystems', () => {
    const npmScoped = PackageURL.fromString(
      'pkg:NPM/%40Vowen/Purl@0.1.0?repository_url=https://registry.npmjs.org&arch=arm64#src/index.mts',
    )
    assert.equal(npmScoped.type, PURL_TYPE.NPM)
    assert.equal(npmScoped.namespace, '@vowen')
    assert.equal(npmScoped.name, 'purl')
    assert.equal(npmScoped.version, '0.1.0')
    assert.equal(npmScoped.qualifiers?.[PurlQualifierNames.ARCH], 'arm64')
    assert.equal(npmScoped.subpath, 'src/index.mts')
    assert.equal(
      npmScoped.toString(),
      'pkg:npm/%40vowen/purl@0.1.0?arch=arm64&repository_url=https://registry.npmjs.org#src/index.mts',
    )
    assert.equal(npmScoped.toJSON(), npmScoped.toString())
    assert.deepEqual(npmScoped.toObject().name, 'purl')

    // PyPI PEP 503 normalization
    const pypi = PackageURL.fromString('pkg:pypi/Django_Rest.Framework@3.15.0')
    assert.equal(pypi.name, 'django-rest-framework')
    assert.equal(pypi.toString(), 'pkg:pypi/django-rest-framework@3.15.0')

    // Go multi-segment namespace
    const go = PackageURL.fromGolang(
      'github.com/Google/Go-Cmp',
      'v0.6.0',
      './cmp',
    )
    assert.equal(go.namespace, 'github.com/google')
    assert.equal(go.name, 'go-cmp')
    assert.equal(go.subpath, 'cmp')
    const goBare = PackageURL.fromGolang('stdlib', '1.23.0')
    assert.equal(goBare.namespace, undefined)
    assert.equal(goBare.name, 'stdlib')

    // Ecosystem factories
    assert.equal(
      PackageURL.fromNpm('@vowen/bom', '0.1.0').toString(),
      'pkg:npm/%40vowen/bom@0.1.0',
    )
    assert.equal(
      PackageURL.fromNpm('lodash', '4.17.21').toString(),
      'pkg:npm/lodash@4.17.21',
    )
    assert.equal(
      PackageURL.fromCargo('serde', '1.0.215').toString(),
      'pkg:cargo/serde@1.0.215',
    )
    assert.equal(
      PackageURL.fromPypi('Requests_Toolbelt', '1.0.0').toString(),
      'pkg:pypi/requests-toolbelt@1.0.0',
    )
    assert.equal(
      PackageURL.fromMaven('org.apache.commons', 'commons-lang3', '3.17.0', {
        classifier: 'sources',
      }).toString(),
      'pkg:maven/org.apache.commons/commons-lang3@3.17.0?classifier=sources',
    )
    assert.equal(
      PackageURL.fromNuget('Newtonsoft.Json', '13.0.3').toString(),
      'pkg:nuget/Newtonsoft.Json@13.0.3',
    )
    assert.equal(
      PackageURL.fromGem('rails', '8.0.0').toString(),
      'pkg:gem/rails@8.0.0',
    )
    assert.equal(
      PackageURL.fromComposer('Symfony', 'Console', '7.2.0').toString(),
      'pkg:composer/symfony/console@7.2.0',
    )
    assert.equal(
      PackageURL.fromGithub(
        'VowenPkg',
        'Vowen',
        'main',
        'packages/purl',
      ).toString(),
      'pkg:github/vowenpkg/vowen@main#packages/purl',
    )
    assert.equal(
      PackageURL.fromGeneric('tool', '1.0.0', 'local').toString(),
      'pkg:generic/local/tool@1.0.0',
    )

    // fromObject + with + URLSearchParams + Map qualifiers
    const fromObj = PackageURL.fromObject({
      type: 'deb',
      namespace: 'Debian',
      name: 'Curl',
      version: '8.9.1',
      qualifiers: { distro: 'bookworm', empty: '' },
      subpath: '/./bin/curl/',
    })
    assert.equal(
      fromObj.toString(),
      'pkg:deb/debian/curl@8.9.1?distro=bookworm#bin/curl',
    )
    const patched = fromObj.with({ version: '8.10.0', subpath: undefined })
    assert.equal(patched.version, '8.10.0')
    assert.equal(patched.subpath, undefined)
    const viaParams = new PackageURL(
      'generic',
      undefined,
      'app',
      '1.0',
      new URLSearchParams([
        ['b', '2'],
        ['a', '1'],
      ]),
    )
    assert.equal(viaParams.toString(), 'pkg:generic/app@1.0?a=1&b=2')
    const viaMap = new PackageURL(
      'generic',
      undefined,
      'app',
      undefined,
      new Map([['k', 'v']]),
    )
    assert.equal(viaMap.toString(), 'pkg:generic/app?k=v')
    assert.equal(
      stringifyPurl({ type: 'npm', name: 'x', qualifiers: { a: '' } }),
      'pkg:npm/x',
    )

    // PurlBuilder fluent API
    const built = PurlBuilder.npm('@vowen/purl')
      .version('0.1.0')
      .qualifier('arch', 'arm64')
      .subpath('index.mts')
      .build()
    assert.equal(
      built.toString(),
      'pkg:npm/%40vowen/purl@0.1.0?arch=arm64#index.mts',
    )
    assert.equal(PurlBuilder.npm('chalk').build().toString(), 'pkg:npm/chalk')
    assert.equal(
      PurlBuilder.cargo('tokio').version('1.42.0').build().toString(),
      'pkg:cargo/tokio@1.42.0',
    )
    assert.equal(
      PurlBuilder.pypi('pytest').build().toString(),
      'pkg:pypi/pytest',
    )
    assert.equal(
      PurlBuilder.maven('com.google.guava', 'guava')
        .type('maven')
        .name('guava')
        .qualifiers({ type: 'jar' })
        .qualifiers(undefined)
        .build()
        .toString(),
      'pkg:maven/com.google.guava/guava',
    )
  })

  it('rejects malformed PURLs, invalid ecosystem rules, and injection characters', () => {
    assert.equal(containsInjectionCharacters('safe-1.0'), false)
    assert.equal(containsInjectionCharacters('bad\u0000null'), true)
    assert.equal(findInjectionCharCode('bad\u202Ebidi'), 0x20_2e)
    assert.equal(formatInjectionChar(0x0a), 'U+000A')

    assert.throws(() => PackageURL.fromString(''), PurlError)
    assert.throws(
      () => PackageURL.fromString(123 as unknown as string),
      PurlError,
    )
    assert.throws(() => PackageURL.fromString('not-a-purl'), PurlError)
    assert.throws(() => PackageURL.fromString('http:npm/foo'), PurlError)
    assert.throws(() => PackageURL.fromString('pkg:npm'), PurlError)
    assert.throws(() => PackageURL.fromString('pkg:npm/'), PurlError)
    assert.throws(() => PackageURL.fromString('pkg:1bad/foo'), PurlError)
    assert.throws(() => PackageURL.fromString('pkg:npm/foo?badqual'), PurlError)
    assert.throws(() => PackageURL.fromString('pkg:npm/foo?=val'), PurlError)
    assert.throws(
      () => PackageURL.fromString('pkg:npm/foo?1bad=val'),
      PurlError,
    )
    assert.throws(
      () => PackageURL.fromString('pkg:npm/foo#%E0%A4%A'),
      PurlError,
    )
    assert.throws(
      () => PackageURL.fromString('pkg:npm/foo#../escape'),
      PurlError,
    )
    assert.throws(
      () => PackageURL.fromString('pkg:npm/foo\nbar'),
      PurlInjectionError,
    )
    assert.throws(
      () => PackageURL.fromString('pkg:npm/foo%0Abar'),
      PurlInjectionError,
    )
    assert.throws(
      () => PackageURL.fromString('pkg:maven/no-namespace@1.0'),
      PurlError,
    )
    assert.throws(
      () => PackageURL.fromString('pkg:cargo/bad-ns/serde@1.0'),
      PurlError,
    )
    assert.throws(
      () => PackageURL.fromString('pkg:npm/unscoped/foo@1.0'),
      PurlError,
    )
    assert.throws(() => new PackageURL('npm', undefined, 'bad name'), PurlError)
    assert.throws(() => new PackageURL('npm', undefined, ''), PurlError)
    assert.throws(() => new PackageURL('pub', undefined, 'bad-dash'), PurlError)
    assert.throws(
      () => new PackageURL('npm', 'bad\u0007', 'x'),
      PurlInjectionError,
    )
    assert.throws(
      () => new PackageURL('npm', undefined, 'x', '1\u0000'),
      PurlInjectionError,
    )

    const goodRes = PackageURL.tryFromString('pkg:cargo/ripgrep@14.1.1')
    assert.equal(goodRes.ok, true)
    const badRes = PackageURL.tryFromString('pkg:bad')
    assert.equal(badRes.ok, false)
  })

  it('compares, matches, converts URLs, and parses specifiers and Git deps', () => {
    const a = PackageURL.fromNpm('acorn', '8.14.0')
    const b = PackageURL.fromNpm('zod', '3.24.0')
    assert.ok(comparePurls(a, b) < 0)
    assert.ok(comparePurls(b, a) > 0)
    assert.equal(comparePurls(a, 'pkg:npm/acorn@8.14.0'), 0)
    assert.equal(equalsPurls(a, 'pkg:npm/acorn@8.14.0'), true)
    assert.equal(a.equals(b), false)
    assert.ok(a.compare(b) < 0)

    const matcher = createMatcher({
      type: 'npm',
      namespace: '@vowen',
      qualifiers: { arch: 'arm64' },
    })
    assert.equal(matcher('pkg:npm/%40vowen/purl@0.1.0?arch=arm64'), true)
    assert.equal(matcher('pkg:cargo/serde@1.0.0'), false)
    assert.equal(matchesPurl('pkg:npm/a@1.0#sub', { namespace: '@x' }), false)
    assert.equal(matchesPurl('pkg:npm/a@1.0#sub', { name: 'b' }), false)
    assert.equal(matchesPurl('pkg:npm/a@1.0#sub', { version: '2.0' }), false)
    assert.equal(matchesPurl('pkg:npm/a@1.0#sub', { subpath: 'other' }), false)
    assert.equal(
      matchesPurl('pkg:npm/a@1.0', { qualifiers: { k: 'v' } }),
      false,
    )

    assert.deepEqual(splitPurlPackageName('@vowen/purl'), {
      namespace: '@vowen',
      name: 'purl',
    })
    assert.deepEqual(splitPurlPackageName('lodash'), {
      namespace: undefined,
      name: 'lodash',
    })
    assert.deepEqual(parseNpmSpecifier('@vowen/purl@0.1.0'), {
      namespace: '@vowen',
      name: 'purl',
      version: '0.1.0',
    })
    assert.deepEqual(parseNpmSpecifier('@vowen/purl'), {
      namespace: '@vowen',
      name: 'purl',
      version: undefined,
    })
    assert.deepEqual(parseNpmSpecifier('@malformed'), {
      namespace: undefined,
      name: '@malformed',
      version: undefined,
    })
    assert.deepEqual(parseNpmSpecifier('lodash@4.17.21'), {
      namespace: undefined,
      name: 'lodash',
      version: '4.17.21',
    })
    assert.deepEqual(parseNpmSpecifier('lodash'), {
      namespace: undefined,
      name: 'lodash',
      version: undefined,
    })

    assert.equal(
      gitDepToPurl('https://github.com/vowenpkg/vowen.git#v0.1.0')?.toString(),
      'pkg:github/vowenpkg/vowen@v0.1.0',
    )
    assert.equal(
      gitDepToPurl({
        url: 'git@bitbucket.org:org/repo.git',
        commit: 'abc123',
      })?.toString(),
      'pkg:bitbucket/org/repo@abc123',
    )
    assert.equal(
      gitDepToPurl('https://gitlab.com/team/tool.git#main')?.type,
      'generic',
    )
    assert.equal(gitDepToPurl('not-a-git-url'), undefined)
    assert.equal(ownerRepoFromGitUrl('invalid'), undefined)

    assert.equal(isResolvableVersion('1.2.3'), true)
    assert.equal(isResolvableVersion('workspace:*'), false)
    assert.equal(isResolvableVersion('catalog:'), false)
    assert.equal(isResolvableVersion(undefined), false)

    // UrlConverter across ecosystems
    assert.equal(
      UrlConverter.toRepositoryUrl(PackageURL.fromNpm('lodash', '4.17.21')),
      'https://www.npmjs.com/package/lodash/v/4.17.21',
    )
    assert.equal(
      UrlConverter.toDownloadUrl(PackageURL.fromNpm('@vowen/purl', '0.1.0')),
      'https://registry.npmjs.org/@vowen/purl/-/purl-0.1.0.tgz',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(PackageURL.fromCargo('serde', '1.0.0')),
      'https://crates.io/crates/serde/1.0.0',
    )
    assert.equal(
      UrlConverter.toDownloadUrl(PackageURL.fromCargo('serde', '1.0.0')),
      'https://crates.io/api/v1/crates/serde/1.0.0/download',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(PackageURL.fromPypi('requests', '2.32.0')),
      'https://pypi.org/project/requests/2.32.0/',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(
        PackageURL.fromGolang('golang.org/x/sync', 'v0.10.0'),
      ),
      'https://pkg.go.dev/golang.org/x/sync@v0.10.0',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(
        PackageURL.fromMaven('org.junit', 'junit', '5.11.0'),
      ),
      'https://central.sonatype.com/artifact/org.junit/junit/5.11.0',
    )
    assert.equal(
      UrlConverter.toDownloadUrl(
        PackageURL.fromMaven('org.junit', 'junit', '5.11.0'),
      ),
      'https://repo1.maven.org/maven2/org/junit/junit/5.11.0/junit-5.11.0.jar',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(PackageURL.fromNuget('Serilog', '4.1.0')),
      'https://www.nuget.org/packages/Serilog/4.1.0',
    )
    assert.equal(
      UrlConverter.toDownloadUrl(PackageURL.fromNuget('Serilog', '4.1.0')),
      'https://api.nuget.org/v3-flatcontainer/serilog/4.1.0/serilog.4.1.0.nupkg',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(PackageURL.fromGem('rack', '3.1.0')),
      'https://rubygems.org/gems/rack/versions/3.1.0',
    )
    assert.equal(
      UrlConverter.toDownloadUrl(PackageURL.fromGem('rack', '3.1.0')),
      'https://rubygems.org/downloads/rack-3.1.0.gem',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(
        PackageURL.fromComposer('monolog', 'monolog', '3.8.0'),
      ),
      'https://packagist.org/packages/monolog/monolog',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(
        PackageURL.fromGithub('vowenpkg', 'vowen', 'main'),
      ),
      'https://github.com/vowenpkg/vowen/tree/main',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(new PackageURL('bitbucket', 'a', 'b')),
      'https://bitbucket.org/a/b',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(
        new PackageURL('hex', undefined, 'jason', '1.4.4'),
      ),
      'https://hex.pm/packages/jason/1.4.4',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(
        new PackageURL('pub', undefined, 'http', '1.2.2'),
      ),
      'https://pub.dev/packages/http/versions/1.2.2',
    )
    assert.equal(
      UrlConverter.toRepositoryUrl(
        new PackageURL('generic', undefined, 'x', undefined, {
          repository_url: 'https://example.com',
        }),
      ),
      'https://example.com',
    )
    assert.equal(
      UrlConverter.toDownloadUrl(
        new PackageURL('generic', undefined, 'x', '1.0', {
          download_url: 'https://example.com/x.tgz',
        }),
      ),
      'https://example.com/x.tgz',
    )
    assert.equal(
      UrlConverter.toDownloadUrl(PackageURL.fromNpm('lodash')),
      undefined,
    )
    assert.equal(
      UrlConverter.toDownloadUrl(PackageURL.fromPypi('requests', '2.32.0')),
      undefined,
    )
  })

  it('parses, formats, and evaluates Vers ranges and semver comparisons', () => {
    const range = Vers.parse('vers:npm/>=1.0.0|<2.0.0|!=1.5.0')
    assert.equal(range.scheme, 'npm')
    assert.equal(range.contains('1.0.0'), true)
    assert.equal(range.contains('1.5.0'), false)
    assert.equal(range.contains('2.0.0'), false)
    assert.equal(range.toString(), 'vers:npm/>=1.0.0|<2.0.0|!=1.5.0')

    const exact = Vers.parse('vers:cargo/1.2.3|1.4.0')
    assert.equal(exact.contains('1.2.3'), true)
    assert.equal(exact.contains('1.3.0'), false)
    assert.equal(exact.toString(), 'vers:cargo/1.2.3|1.4.0')

    const excludeOnly = Vers.parse('vers:pypi/!=1.0.0')
    assert.equal(excludeOnly.contains('2.0.0'), true)
    assert.equal(excludeOnly.contains('1.0.0'), false)

    const wild = Vers.parse('vers:generic/*')
    assert.equal(wild.wildcard, true)
    assert.equal(wild.contains('anything'), true)
    assert.equal(wild.toString(), 'vers:generic/*')

    assert.equal(Vers.parse('vers:npm/>1.0.0|<=1.2.0').contains('1.2.0'), true)
    assert.ok(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.2') < 0)
    assert.ok(compareSemver('1.0.0-alpha', '1.0.0') < 0)
    assert.ok(compareSemver('1.0.0', '1.0.0-alpha') > 0)
    assert.ok(compareSemver('1.0.0-1', '1.0.0-alpha') < 0)
    assert.ok(compareSemver('1.0.0-alpha', '1.0.0-1') > 0)
    assert.ok(compareSemver('1.0.0-alpha', '1.0.0-beta') < 0)
    assert.ok(compareSemver('1.0.0-alpha', '1.0.0-alpha.1') < 0)
    assert.ok(compareSemver('1.0.0-alpha.1', '1.0.0-alpha') > 0)
    assert.ok(compareSemver('1.1.0', '1.2.0') < 0)
    assert.ok(compareSemver('1.1.1', '1.1.2') < 0)
    assert.ok(compareSemver('2.0.0', '1.9.9') > 0)
    assert.ok(compareSemver('abc', 'def') < 0)

    assert.throws(() => Vers.parse('npm/1.0.0'), PurlError)
    assert.throws(() => Vers.parse('vers:npm'), PurlError)
    assert.throws(() => Vers.parse('vers:npm/'), PurlError)
    assert.throws(() => Vers.parse('vers:1bad/1.0.0'), PurlError)
    assert.throws(() => Vers.parse('vers:npm/*|1.0.0'), PurlError)
    assert.throws(() => Vers.parse('vers:npm/|||'), PurlError)
  })
})
