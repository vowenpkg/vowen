import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import * as util from '../../../../../../template/base/universal/.git-hooks/_shared/util.mts'

describe('util barrel', () => {
  it('re-exports runtime, scanner, git, gate, and canonical helpers', () => {
    const exportedFunctions = [
      util.normalizePath,
      util.isPurePlaceholder,
      util.suggestPlaceholder,
      util.isInsideBackticks,
      util.lineIsSuppressed,
      util.looksLikeDocumentation,
      util.suppressionFor,
      util.splitLines,
      util.stripTemplateLayer,
      util.suppressionCoversLine,
      util.filterAllowedApiKeys,
      util.scanAwsKeys,
      util.scanGitHubTokens,
      util.scanPersonalPaths,
      util.scanPrivateKeys,
      util.scanVowenApiKeys,
      util.scanDocsPnpmFirst,
      util.scanNpxDlx,
      util.scanPackageJsonPnpmOverrides,
      util.suggestNpxReplacement,
      util.scanCrossRepoPaths,
      util.scanLoggerLeaks,
      util.suggestLoggerReplacement,
      util.commentTextOf,
      util.scanPrProcessComments,
      util.scanLinearRefs,
      util.stripScanLabels,
      util.isSourceCodeFile,
      util.isStructuredDataFile,
      util.readFileForScan,
      util.shouldSkipFile,
      util.shouldSkipSourceScan,
      util.git,
      util.gitLines,
      util.gitOrThrow,
      util.gitWithInput,
      util.catastrophicDeletionFromCounts,
      util.catastrophicDeletionReason,
      util.checkOxlintRuleWiringStaged,
      util.mergeInProgress,
      util.runStagedTestsReminder,
      util.stagedIndexIsEmpty,
      util.scanAiConfigPoison,
      util.scanProgrammaticClaudeLockdown,
      util.scanSoakExcludeDateAnnotations,
      util.containsAiAttribution,
      util.stripAiAttribution,
      util.scanExternalIssueRefs,
      util.scanCanonicalForkPaths,
    ]

    for (const fn of exportedFunctions) {
      assert.equal(typeof fn, 'function')
    }

    assert.ok(util.PERSONAL_PATH_RE instanceof RegExp)
    assert.ok(util.SOURCE_FILE_RE instanceof RegExp)
    assert.ok(util.AI_ATTRIBUTION_RE instanceof RegExp)
    assert.ok(util.ALLOWED_ISSUE_REF_ORGS instanceof Set)
    assert.equal(typeof util.FAKE_TOKEN_MARKER, 'string')
    assert.equal(typeof util.FAKE_TOKEN_LEGACY, 'string')
    assert.equal(typeof util.VOWEN_SECURITY_ENV, 'string')
    assert.ok(Array.isArray(util.VOWEN_TOKEN_ENV_NAMES))
  })

  it('smoke-tests representative re-exported helpers', () => {
    assert.equal(util.normalizePath('a\\b\\c.mts'), 'a/b/c.mts')
    assert.deepEqual(util.splitLines('a\r\nb\nc'), ['a', 'b', 'c'])
    assert.equal(util.isSourceCodeFile('src/app.mts'), true)
    assert.equal(util.shouldSkipFile('test/app.test.mts'), true)
    assert.deepEqual(util.scanLinearRefs('fix ENG-42'), ['ENG-42'])
    assert.equal(util.containsAiAttribution('Co-Authored-By: Claude'), true)
  })
})
