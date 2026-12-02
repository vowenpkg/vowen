import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  DEFAULT_CATALOG_PATH,
  buildScriptCatalog,
  renderCatalogJson,
} from '../../../../packages/check/codify/catalog.mts'
import { logReportFailures } from '../../../../packages/check/codify/check-report.mts'
import {
  runCodeIsLawChecks,
  runCodeIsLawChecksAsync,
  runCodeIsLawCli,
  verifyShellHookHealth,
} from '../../../../packages/check/codify/check.mts'

test('runCodeIsLawChecks scans packages/ai/catalog/skills, verifies shellHook, and flags misplaced .config data', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-code-is-law-check-'))
  try {
    mkdirSync(path.join(root, '.config'), { recursive: true })
    mkdirSync(path.join(root, 'data'), { recursive: true })
    mkdirSync(path.join(root, 'packages/ai/catalog/skills/demo'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, 'packages/ai/catalog/skills/demo/SKILL.md'),
      '```sh\npnpm test\n```\n',
    )
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(root, 'scripts/catalog.mts'),
      '/** Generate script catalog. */\nprocess.exit(0)\n',
    )
    writeFileSync(
      path.join(root, '.config/script-outputs.json'),
      JSON.stringify({
        schemaVersion: 1,
        outputs: [
          {
            output: DEFAULT_CATALOG_PATH,
            generator: 'scripts/catalog.mts',
            checkArgs: ['--check'],
          },
        ],
      }),
    )
    const catalog = buildScriptCatalog(root)
    writeFileSync(
      path.resolve(root, DEFAULT_CATALOG_PATH),
      renderCatalogJson(catalog),
    )

    assert.equal(verifyShellHookHealth(root).ok, true)
    assert.equal(
      verifyShellHookHealth(root, {
        evaluateShell: () => ({
          decision: 'allow',
          command: '',
          violations: [],
          suggestions: [],
        }),
      }).ok,
      false,
    )

    const report = runCodeIsLawChecks(root)
    assert.equal(report.ok, true)
    assert.equal(report.dataPlacement.ok, true)
    assert.equal(report.codeHygiene.ok, true)
    assert.equal(report.gitHygiene.ok, true)
    assert.equal(report.perfBaselines.ok, true)
    assert.equal(report.packageIdentity.ok, true)
    assert.equal(report.packageReadmes.ok, true)
    assert.equal(report.lockstep.ok, true)
    assert.equal(report.telemetryLockdown.ok, true)
    assert.equal(report.publicSurface.ok, true)
    assert.equal(report.fileSize.ok, true)
    assert.equal(report.testHygiene.ok, true)
    assert.equal(report.jsonIntegrity.ok, true)
    assert.equal(report.tsconfig.ok, true)
    assert.equal(report.engines.ok, true)
    assert.equal(report.readme.ok, true)
    assert.equal(report.npmrc.ok, true)
    assert.equal(report.cargoConfig.ok, true)
    assert.equal(report.goMod.ok, true)
    assert.equal(report.dockerHygiene.ok, true)
    assert.equal(report.secrets.ok, true)
    assert.equal(report.changelog.ok, true)
    assert.equal(report.license.ok, true)
    assert.equal(report.markdownHygiene.ok, true)
    assert.equal(report.timelessDocs.ok, true)
    assert.equal(report.pythonConfig.ok, true)
    assert.equal(report.githubMeta.ok, true)
    assert.equal(report.mcpConfig.ok, true)
    assert.equal(report.editorconfig.ok, true)
    assert.equal(report.textHygiene.ok, true)
    assert.equal(report.packageSecurity.ok, true)
    assert.equal(report.lockfileHygiene.ok, true)
    assert.equal(report.svgHygiene.ok, true)
    assert.equal(report.htmlHygiene.ok, true)
    assert.equal(report.miseConfig.ok, true)
    assert.equal(report.nodeVersion.ok, true)
    assert.equal(report.gitattributes.ok, true)
    assert.equal(report.gitignore.ok, true)
    assert.equal(report.pnpmWorkspace.ok, true)
    assert.equal(report.claudeSettings.ok, true)
    assert.equal(report.opencodeConfig.ok, true)
    assert.equal(report.githooks.ok, true)
    assert.equal(report.binScripts.ok, true)
    assert.equal(report.patches.ok, true)
    assert.equal(report.configSecurity.ok, true)
    assert.equal(report.githubGovernance.ok, true)
    assert.equal(report.codexConfig.ok, true)
    assert.equal(report.agentBrowser.ok, true)
    assert.equal(report.sfwBypass.ok, true)
    assert.equal(report.gitAuthors.ok, true)
    assert.equal(report.vowenConfig.ok, true)
    assert.equal(report.shellScripts.ok, true)
    assert.equal(report.oxfmtConfig.ok, true)
    assert.equal(report.schemaFiles.ok, true)
    assert.equal(report.envExample.ok, true)
    assert.equal(report.dockerCompose.ok, true)
    assert.equal(report.k8sHygiene.ok, true)
    assert.equal(report.terraformHygiene.ok, true)
    assert.equal(report.miseLock.ok, true)
    assert.equal(report.snippetsLock.ok, true)
    assert.equal(report.imageOptConfig.ok, true)
    assert.equal(report.governanceSettings.ok, true)
    assert.equal(report.templateHygiene.ok, true)
    assert.equal(report.symlinks.ok, true)
    assert.equal(report.caseCollisions.ok, true)
    assert.equal(report.emptyFiles.ok, true)
    assert.equal(report.packageManager.ok, true)
    assert.equal(report.apiSpecs.ok, true)
    assert.equal(report.astGrepConfig.ok, true)
    assert.equal(report.makefileHygiene.ok, true)
    assert.equal(report.vowenChecks.ok, true)
    assert.equal(report.bundles.ok, true)
    assert.equal(report.aiCatalog.ok, true)
    assert.equal(report.erasableTs.ok, true)
    assert.equal(report.noBarrelFiles.ok, true)
    assert.equal(report.sourceInvariants.ok, true)
    assert.equal(report.nodeImports.ok, true)
    assert.equal(report.workspaceDeps.ok, true)
    assert.equal(report.devcontainer.ok, true)
    assert.equal(report.precommitConfig.ok, true)
    assert.equal(report.renovateConfig.ok, true)
    assert.equal(report.helmCharts.ok, true)
    assert.equal(report.rubyGemfile.ok, true)
    assert.equal(report.javaGradle.ok, true)
    assert.equal(report.edgeHosting.ok, true)
    assert.equal(report.markdownlintConfig.ok, true)
    assert.equal(report.tazeConfig.ok, true)
    assert.equal(report.vitestConfig.ok, true)
    assert.equal(report.playwrightConfig.ok, true)
    assert.equal(report.rolldownConfig.ok, true)
    assert.equal(report.prettierIgnore.ok, true)
    assert.equal(report.sqlHygiene.ok, true)
    assert.equal(report.graphqlHygiene.ok, true)
    assert.equal(report.protobufHygiene.ok, true)
    assert.equal(report.nginxConfig.ok, true)
    assert.equal(report.systemdUnits.ok, true)
    assert.equal(report.ansibleHygiene.ok, true)
    assert.equal(report.gitlabCi.ok, true)
    assert.equal(report.circleciConfig.ok, true)
    assert.equal(report.biomeConfig.ok, true)
    assert.equal(report.denoConfig.ok, true)
    assert.equal(report.bunConfig.ok, true)
    assert.equal(report.nixFlake.ok, true)
    assert.equal(report.swiftPackage.ok, true)
    assert.equal(report.dotnetProject.ok, true)
    assert.equal(report.claudePlugin.ok, true)
    assert.equal(report.viteConfig.ok, true)
    assert.equal(report.dockerignore.ok, true)
    assert.equal(report.npmignore.ok, true)
    assert.equal(report.turboNxConfig.ok, true)
    assert.equal(report.cspHeaders.ok, true)
    assert.equal(report.robotsSecurityTxt.ok, true)
    assert.equal(report.htaccessConfig.ok, true)
    assert.equal(report.caddyfile.ok, true)
    assert.equal(report.haproxyConfig.ok, true)
    assert.equal(report.awsSamCfn.ok, true)
    assert.equal(report.serverlessConfig.ok, true)
    assert.equal(report.pulumiConfig.ok, true)
    assert.equal(report.vagrantfile.ok, true)
    assert.equal(report.packerConfig.ok, true)
    assert.equal(report.phpComposer.ok, true)
    assert.equal(report.elixirMix.ok, true)
    assert.equal(report.dartPubspec.ok, true)
    assert.equal(report.mavenPom.ok, true)
    assert.equal(report.justfileTaskfile.ok, true)
    assert.equal(report.azurePipelines.ok, true)
    assert.equal(report.bitbucketPipelines.ok, true)
    assert.equal(report.buildkitePipeline.ok, true)
    assert.equal(report.travisCi.ok, true)
    assert.equal(report.goreleaserConfig.ok, true)
    assert.equal(report.nextConfig.ok, true)
    assert.equal(report.astroSvelteConfig.ok, true)
    assert.equal(report.jestConfig.ok, true)
    assert.equal(report.eslintConfig.ok, true)
    assert.equal(report.storybookConfig.ok, true)
    assert.equal(report.cursorRules.ok, true)
    assert.equal(report.vscodeSettings.ok, true)
    assert.equal(report.kustomizeConfig.ok, true)
    assert.equal(report.argoFlux.ok, true)
    assert.equal(report.prometheusConfig.ok, true)
    assert.equal(report.cmakeHygiene.ok, true)
    assert.equal(report.bazelConfig.ok, true)
    assert.equal(report.mesonBuild.ok, true)
    assert.equal(report.conanVcpkg.ok, true)
    assert.equal(report.zigBuild.ok, true)
    assert.equal(report.declarativePacks.ok, true)
    assert.equal(report.crossFileParity.ok, true)
    assert.equal(report.proseRecipes.scannedFiles, 1)
    assert.equal(report.shellHook.ok, true)

    const asyncReport = await runCodeIsLawChecksAsync(root, {
      skipOutputs: true,
      includeDocs: true,
    })
    assert.equal(asyncReport.ok, true)
    const asyncFull = await runCodeIsLawChecksAsync(root, {
      runner: async () => ({ status: 0, stderr: '' }),
    })
    assert.equal(asyncFull.ok, true)

    // Misplaced generated file under .config/ fails dataPlacement
    writeFileSync(path.join(root, '.config/bad.generated.json'), '{}')
    const failed = runCodeIsLawChecks(root, { skipOutputs: true })
    assert.equal(failed.ok, false)
    assert.equal(failed.dataPlacement.ok, false)
    assert.deepEqual(failed.dataPlacement.misplaced, [
      '.config/bad.generated.json',
    ])
    assert.equal(runCodeIsLawCli(['--skip-outputs'], root), 1)
    assert.equal(runCodeIsLawCli(['--skip-outputs', '--json'], root), 1)

    // Clean pass CLI output + unified flags (--fix-dry-run, --changed-only, --mine-laws)
    rmSync(path.join(root, '.config/bad.generated.json'))
    assert.equal(runCodeIsLawCli(['--skip-outputs'], root), 0)
    assert.equal(runCodeIsLawCli(['--skip-outputs', '--sarif'], root), 0)
    assert.equal(runCodeIsLawCli(['--skip-outputs', '--fix-dry-run'], root), 0)
    assert.equal(
      runCodeIsLawCli(['--changed-only', '--files', '.npmrc'], root),
      0,
    )
    assert.equal(runCodeIsLawCli(['--mine-laws', '--json'], root), 0)

    // Exercise failure reporter branches (stale catalog, outputs, undocumented CLI, catalogQuality, section failures, shellHook)
    writeFileSync(
      path.join(root, 'scripts/undoc.mts'),
      '#!/usr/bin/env node\nconsole.log(1)\n',
    )
    writeFileSync(
      path.join(root, 'scripts/bad-meta.mts'),
      '#!/usr/bin/env node\nconst meta = { describe: "Run ${target}", help: "Usage: ${cmd}" }\n',
    )
    writeFileSync(path.join(root, 'data/unreg.generated.json'), '{}')
    writeFileSync(path.join(root, '.env'), 'SECRET=1\n')
    const qualityReport = runCodeIsLawChecks(root, { skipOutputs: true })
    assert.equal(qualityReport.ok, false)
    assert.equal(qualityReport.catalogQuality?.ok, false)
    assert.ok(
      qualityReport.catalogQuality?.issues.some(
        issue =>
          issue.path === 'scripts/bad-meta.mts' &&
          issue.reason.includes('unresolved template placeholder'),
      ),
    )
    assert.equal(
      runCodeIsLawCli([], root, () => ({ status: 1, stderr: 'drift' })),
      1,
    )
    logReportFailures({
      ...report,
      ok: false,
      shellHook: { ok: false, checked: 2, reason: 'hook self-check failed' },
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
