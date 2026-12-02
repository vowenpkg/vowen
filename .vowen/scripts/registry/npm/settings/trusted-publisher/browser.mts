#!/usr/bin/env node
/*
 * @file Npm Trusted Publisher settings driver — reads and mass-applies the
 *   vowen's canonical GitHub Actions trusted-publisher config across packages
 *   through a constrained Browse task against
 *   `https://www.npmjs.com/package/<pkg>/access`. Modes: `read <pkg…>` prints each package's
 *   CURRENT form values as a table (read-only); `apply <pkg…>` prints the
 *   current-to-desired diff per package and is DRY-RUN BY DEFAULT — `--drive` (the agent takes the wheel of your signed-in session)
 *   fills the form (workflow filename, environment name, allowed-action
 *   checkboxes) and clicks Save, then RE-READS the form and only counts the
 *   package done when the saved state matches desired: success is the page's
 *   answer, never the click. `--vowen-registry` expands the worklist to
 *   every owned @vowen-registry/* package from vowen-registry's immutable
 *   committed `packages/npm/<package>/package.json` manifest blobs.
 *   Fail-soft per package: one failure never aborts the batch; a summary
 *   prints at the end. The pure planners live in
 *   `trusted-publisher/parse.mts` + `trusted-publisher/plan.mts`. The sign-in and
 *   challenge contract — reuse the seeded session, PAUSE a human-verification
 *   challenge for the operator instead of blind-retrying — is owned by
 *   Browse's explicit human handoff; see
 *   `docs/vowen/agents.md/npm-anti-bot-rhythm.md`.
 *   Usage: node .vowen/scripts/registry/npm/settings/trusted-publisher/browser.mts
 *   read|apply [<pkg>…] [--vowen-registry] [--drive] [--repo <owner/name>]
 *   [--workflow <file.yml>] [--environment <name>]
 */

import { getScriptArgs } from '../../../../process/script-output.mts'
import process from 'node:process'

import { errorMessage } from '../../../../errors/message.mts'

import { isMainModule } from '../../../../process/is-main-module.mts'
import { isJsonRequested, runMain } from '../../../../process/main/run.mts'
import type { ScriptMeta } from '../../../../process/main/run.mts'
import type { ScriptResult } from '../../../../process/script-result.mts'
import { logger } from '../../../shared.mts'
import type { BrowseTask } from '../../../../browser/browse/task.mts'
import { withBrowseTask } from '../../../../browser/browse/task.mts'
import {
  desiredTrustedPublisher,
  diffTrustedPublisher,
  formatApplySummary,
  formatPartialSaveFailure,
  LEGACY_WORKFLOW_FILENAMES,
  legacyPublisherPermissionMismatch,
  renderPlannedEdits,
  renderReadTable,
  verifySavedState,
} from './plan.mts'
import type { AccessReadRow, ApplyResult } from './plan.mts'
import { PUBLISH_FIRST } from '../migrations.mts'
import { parseTrustedPublisherReadResult } from './parse.mts'
import type {
  TrustedPublisherReadResult,
  TrustedPublisherCurrent,
} from './parse.mts'
import { readPublisherNapiPlatforms } from '../publisher-source.mts'
import { npmWhoami } from '../../auth-identity.mts'
import { verifyNpmBrowseIdentity } from '../../npm-browse-identity.mts'
import { readNpmAccessContext } from '../../web-context.mts'
import {
  parseTrustedPublisherArgs,
  TRUSTED_PUBLISHER_USAGE,
} from './arguments.mts'
import { readVowenRegistryWorklist } from './worklist.mts'
import { runTrustedPublisherPermissionMode } from './permissions-cli.mts'

const NPM_ORIGIN = 'https://www.npmjs.com'
export const NPM_OTP_WAIT_MS = 24 * 60 * 60 * 1000

export function npmOtpWakePhrase(pkg: string): string {
  return `resume npm OTP for ${pkg}`
}

function bindingMatchesRepository(
  binding: TrustedPublisherCurrent,
  repository: string,
): boolean {
  return `${binding.repositoryOwner}/${binding.repositoryName}` === repository
}

export function accessUrl(pkg: string): string {
  return `${NPM_ORIGIN}/package/${encodeURIComponent(pkg)}/access`
}
async function readTrustedPublisher(
  task: BrowseTask,
  pkg: string,
  expectedAccount: string,
  mayHandoff = true,
) {
  const ctxResult = await readNpmAccessContext(task, pkg)
  if (ctxResult.state === 'challenge') {
    if (!mayHandoff) {
      throw new Error('npm challenge remained after human handoff')
    }
    const { outcome } = await waitForNpmOtp(task, pkg)
    if (outcome !== 'continued') {
      throw new Error(`npm trusted-publisher challenge ${outcome}`)
    }
    return await readTrustedPublisher(task, pkg, expectedAccount, false)
  }
  if (ctxResult.state === 'ok' && ctxResult.context) {
    await verifyNpmBrowseIdentity(task, expectedAccount)
    return ctxResult.context
  }
  const result = await task.call<Record<string, unknown>>('eval', {
    expression: `arg => {
      if (location.origin !== 'https://www.npmjs.com' || decodeURIComponent(location.pathname) !== '/package/' + arg.packageName + '/access') return { state: 'wrong-page' };
      const body = document.body?.innerText || '';
      const visible = element => element.getClientRects().length > 0;
      const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]')].filter(input => input.form && visible(input));
      if (location.pathname.startsWith('/escalate') || otp.length === 1 || /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(body)) return { state: 'challenge' };
      if (/sign in to npm/i.test(body)) return { state: 'signed-out' };
      const rows = [...document.querySelectorAll('[id$="-repoInfo"]')];
      const bindings = rows.map(repo => {
        const match = /^github-([0-9a-f-]{36})-repoInfo$/i.exec(repo.id);
        if (!match) return null;
        const scope = repo.parentElement, id = match[1];
        const environment = scope?.querySelector('[id="github-' + id + '-envName"]');
        const workflow = scope?.querySelector('[id="github-' + id + '-workflowName"]');
        const labels = [...(scope?.querySelectorAll('span') || [])].filter(node => /^Permissions\\s*:?$/i.test(node.textContent.trim()));
        const permissionText = labels[0]?.parentElement?.textContent || '';
        if (!scope || rows.filter(other => other.parentElement === scope).length !== 1 || !environment || !workflow || labels.length !== 1) return null;
        const value = repo.textContent.trim(), slash = value.indexOf('/');
        const permissions = [...(/\\bnpm publish\\b/i.test(permissionText) ? ['createPackage'] : []), ...(/\\bnpm stage publish\\b/i.test(permissionText) ? ['createStagedPackage'] : []), ...(/\\bnpm dist-tag\\b/i.test(permissionText) ? ['manageDistTags'] : [])];
        return { id, provider: 'github', permissions, repositoryOwner: slash < 0 ? value : value.slice(0, slash), repositoryName: slash < 0 ? '' : value.slice(slash + 1), workflowFilename: workflow.textContent.trim(), environmentName: environment.textContent.trim(), allowManageDistTags: permissions.includes('manageDistTags'), allowNpmPublish: permissions.includes('createPackage') };
      });
      if (bindings.some(item => !item)) return { state: 'unknown' };
      if (rows.length > 1) return { state: 'reconcile-required', bindings };
      if (rows.length === 1) return { state: 'configured', current: bindings[0], bindings };
      const owner = document.querySelector('[name="repositoryOwner"]'), form = owner?.form;
      if (!form) return { state: /trusted publisher|publishing access/i.test(body) ? 'unconfigured' : 'unknown' };
      const field = name => form.querySelector('[name="' + name + '"]');
      const publish = form.querySelector('#oidc-allow-publish'), distTags = form.querySelector('#oidc-allow-manage-dist-tags');
      if (!publish || !distTags) return { state: 'unknown' };
      return { state: 'configured', current: { repositoryOwner: owner.value, repositoryName: field('repositoryName')?.value || '', workflowFilename: field('workflowName')?.value || '', environmentName: field('githubEnvironmentName')?.value || '', allowNpmPublish: publish.checked, allowManageDistTags: distTags.checked } };
    }`,
    arg: { packageName: pkg },
  })
  if (result['state'] === 'challenge') {
    if (!mayHandoff) {
      throw new Error('npm challenge remained after human handoff')
    }
    const { outcome } = await waitForNpmOtp(task, pkg)
    if (outcome !== 'continued') {
      throw new Error(`npm trusted-publisher challenge ${outcome}`)
    }
    return await readTrustedPublisher(task, pkg, expectedAccount, false)
  }
  await verifyNpmBrowseIdentity(task, expectedAccount)
  return parseTrustedPublisherReadResult(result)
}

async function waitForNpmOtp(task: BrowseTask, pkg: string) {
  const wakePhrase = npmOtpWakePhrase(pkg)
  logger.info(
    `Paused for npm verification for ${pkg}. Complete and submit any OTP yourself in Chrome, then say: ${wakePhrase}`,
  )
  return await task.handoff(
    `Complete npm verification for ${pkg} in Chrome, including entering and submitting any OTP. Vowen does not read the code.`,
    NPM_OTP_WAIT_MS,
  )
}

interface TrustedPublisherTaskAuthorization {
  readonly packageName: string
  readonly target: TrustedPublisherCurrent
}

async function applyTrustedPublisherForm(
  task: BrowseTask,
  authorization: TrustedPublisherTaskAuthorization,
  current: TrustedPublisherCurrent | undefined,
): Promise<boolean> {
  const target = authorization.target
  if (
    !authorization.packageName ||
    !target.repositoryOwner ||
    !target.repositoryName
  ) {
    throw new Error('Trusted-publisher task authorization is incomplete.')
  }
  const prepare = await task.call<Record<string, unknown>>('eval', {
    expression: `arg => {
      if (location.origin !== 'https://www.npmjs.com' || decodeURIComponent(location.pathname) !== '/package/' + arg.packageName + '/access') return { state: 'wrong-page' };
      const visible = el => el.getClientRects().length > 0;
      const owner = document.querySelector('[name="repositoryOwner"]');
      if (owner?.form && visible(owner) && visible(owner.form)) return { state: 'ready' };
      const repos = [...document.querySelectorAll('[id$="-repoInfo"]')];
      if (arg.current?.id) {
        const repo = repos.filter(el => el.id === 'github-' + arg.current.id + '-repoInfo');
        if (repo.length !== 1) return { state: 'edit-ambiguous' };
        const scope = repo[0].parentElement, workflowId = 'github-' + arg.current.id + '-workflowName';
        const environment = scope?.querySelector('[id="github-' + arg.current.id + '-envName"]');
        const workflow = scope?.querySelector('[id="' + workflowId + '"]');
        if (repo[0].textContent.trim() !== arg.current.repositoryOwner + '/' + arg.current.repositoryName || environment?.textContent.trim() !== arg.current.environmentName || workflow?.textContent.trim() !== arg.current.workflowFilename) return { state: 'observation-mismatch' };
        const wrapper = scope?.parentElement;
        const buttons = [...(wrapper?.querySelectorAll('button') || [])].filter(button => visible(button) && (button.textContent || '').trim() === 'Edit' && (button.getAttribute('aria-describedby') || '').split(/\\s+/).includes(repo[0].id) && (button.getAttribute('aria-describedby') || '').split(/\\s+/).includes(workflowId));
        if (buttons.length !== 1) return { state: 'edit-ambiguous' };
        buttons[0].click(); return { state: 'edit-selected' };
      }
      const buttons = [...document.querySelectorAll('button')].filter(button => visible(button) && !button.disabled);
      const add = buttons.filter(button => ['Add a trusted publisher','Add trusted publisher','Add trusted publisher connection'].includes((button.getAttribute('aria-label') || button.textContent || '').trim()));
      if (add.length === 1) { add[0].click(); return { state: 'add-selected' }; }
      const github = buttons.filter(button => (button.textContent || '').trim() === 'GitHub Actions');
      if (github.length === 1) { github[0].click(); return { state: 'provider-selected' }; }
      return { state: 'form-missing' };
    }`,
    arg: {
      current: current?.id
        ? {
            id: current.id,
            repositoryOwner: current.repositoryOwner,
            repositoryName: current.repositoryName,
            environmentName: current.environmentName,
            workflowFilename: current.workflowFilename,
          }
        : undefined,
      packageName: authorization.packageName,
    },
  })
  if (
    prepare['state'] === 'edit-ambiguous' ||
    prepare['state'] === 'form-missing'
  ) {
    return false
  }
  if (prepare['state'] === 'add-selected') {
    const provider = await task.call<Record<string, unknown>>('eval', {
      expression: `arg => {
        if (location.origin !== 'https://www.npmjs.com' || decodeURIComponent(location.pathname) !== '/package/' + arg.packageName + '/access') return { state: 'wrong-page' };
        const buttons = [...document.querySelectorAll('button')].filter(button => button.getClientRects().length > 0 && !button.disabled && (button.textContent || '').trim() === 'GitHub Actions');
        if (buttons.length !== 1) return { state: 'provider-ambiguous' };
        buttons[0].click(); return { state: 'provider-selected' };
      }`,
      arg: { packageName: authorization.packageName },
    })
    if (provider['state'] !== 'provider-selected') {
      return false
    }
  }
  if (
    ['add-selected', 'provider-selected', 'edit-selected'].includes(
      String(prepare['state']),
    )
  ) {
    try {
      await task.call('wait_for', {
        selector: '[name="repositoryOwner"]',
        state: 'visible',
        timeout: 10_000,
      })
    } catch {
      return false
    }
  }
  const fill = await task.call<Record<string, unknown>>('eval', {
    expression: `arg => {
      if (location.origin !== 'https://www.npmjs.com' || decodeURIComponent(location.pathname) !== '/package/' + arg.packageName + '/access') return { state: 'wrong-page' };
      const owner = document.querySelector('[name="repositoryOwner"]'), form = owner?.form;
      if (!form) return { state: 'form-missing' };
      const field = name => form.querySelector('[name="' + name + '"]');
      const controls = ['repositoryName','workflowName','githubEnvironmentName'].map(field);
      const publish = form.querySelector('#oidc-allow-publish'), dist = form.querySelector('#oidc-allow-manage-dist-tags');
      if (!owner || controls.some(control => !control)) return { state: 'field-missing' };
      const set = (control, value) => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set; setter ? setter.call(control, value) : control.value = value; control.dispatchEvent(new Event('input',{bubbles:true})); control.dispatchEvent(new Event('change',{bubbles:true})); };
      [owner,...controls].forEach((control,index) => set(control, [arg.owner,arg.repo,arg.workflow,arg.environment][index]));
      if (publish && publish.checked !== arg.allowPublish) publish.click();
      if (dist && dist.checked !== arg.allowDistTags) dist.click();
      return { state: owner.value === arg.owner && controls[0].value === arg.repo && controls[1].value === arg.workflow && controls[2].value === arg.environment && (!publish || publish.checked === arg.allowPublish) && (!dist || dist.checked === arg.allowDistTags) ? 'filled' : 'fill-unsettled' };
    }`,
    arg: {
      owner: target.repositoryOwner,
      repo: target.repositoryName,
      workflow: target.workflowFilename,
      environment: target.environmentName,
      allowPublish: target.allowNpmPublish,
      allowDistTags: target.allowManageDistTags,
      packageName: authorization.packageName,
    },
  })
  if (fill['state'] !== 'filled') {
    return false
  }
  const save = await task.call<Record<string, unknown>>('eval', {
    expression: `arg => {
      if (location.origin !== 'https://www.npmjs.com' || decodeURIComponent(location.pathname) !== '/package/' + arg.packageName + '/access') return { state: 'wrong-page' };
      const form = document.querySelector('[name="repositoryOwner"]')?.form;
      if (!form) return { state: 'form-missing' };
      const buttons = [...form.querySelectorAll('button,input[type="submit"]')].filter(el => el.getClientRects().length > 0 && (el.getAttribute('aria-label') || el.textContent || el.value || '').trim() === (arg.creating ? 'Set up new trusted publisher connection' : 'Save changes'));
      if (buttons.length !== 1 || buttons[0].disabled || buttons[0].getAttribute('aria-disabled') === 'true') return { state: 'save-ambiguous' };
      buttons[0].click(); return { state: 'saving' };
    }`,
    arg: { creating: !current, packageName: authorization.packageName },
  })
  return save['state'] === 'saving'
}
async function withTrustedPublisherTask<T>(
  pkg: string,
  run: (task: BrowseTask, expectedAccount: string) => Promise<T>,
): Promise<T> {
  const expectedAccount = await npmWhoami()
  if (!expectedAccount) {
    throw new Error('npm CLI identity is unavailable; refusing browser task.')
  }
  return await withBrowseTask(
    {
      allowedOrigins: [NPM_ORIGIN],
      group: 'npm-trusted-publisher',
      keepVisible: true,
      targetUrl: accessUrl(pkg),
    },
    async task => await run(task, expectedAccount),
  )
}

/**
 * Plan (and with `drive`, perform + verify) one package's trusted-publisher
 * update. Never throws — every outcome is an ApplyResult so the batch keeps
 * moving. `resolveNapiPlatforms` (when supplied) reads the derived repo's
 * `napi.platforms` so a napi platform package targets the napi workflow; its
 * absence keeps the js workflow.
 */
export async function applyOne(
  pkg: string,
  config: {
    drive: boolean
    environmentOverride?: string | undefined
    repoOverride?: string | undefined
    resolveNapiPlatforms?:
      | ((repository: string) => Promise<readonly string[]>)
      | undefined
    workflowOverride?: string | undefined
  },
): Promise<ApplyResult> {
  const cfg = { __proto__: null, ...config } as typeof config
  try {
    // eslint-disable-next-line complexity -- reconciliation lifecycle
    return await withTrustedPublisherTask(
      pkg,
      async (task, expectedAccount) => {
        const read = await readTrustedPublisher(task, pkg, expectedAccount)
        const { bindings, state } = read
        let current = read.current
        if (!current && bindings.length) {
          const repositories = new Set(
            bindings.map(
              binding =>
                `${binding.repositoryOwner ?? ''}/${binding.repositoryName ?? ''}`,
            ),
          )
          if (repositories.size === 1) {
            current = bindings[0]
          }
        }
        const provisional = desiredTrustedPublisher({
          current,
          environmentOverride: cfg.environmentOverride,
          pkg,
          repoOverride: cfg.repoOverride,
          workflowOverride: cfg.workflowOverride,
        })
        if (!provisional) {
          if (bindings.length) {
            return {
              __proto__: null,
              detail:
                'trusted-publisher rows named multiple repositories, and no verified target selected one; no row was changed or deleted',
              pkg,
              status: 'failed',
            }
          }
          return {
            __proto__: null,
            detail:
              `${state} and no repo derivable — pass --repo <owner/name> ` +
              'for a non-@vowen-registry package with no configured repo.',
            pkg,
            status: 'skipped',
          }
        }
        const napiPlatforms =
          !cfg.workflowOverride && cfg.resolveNapiPlatforms
            ? await cfg.resolveNapiPlatforms(
                `${provisional.repositoryOwner}/${provisional.repositoryName}`,
              )
            : undefined
        const desired = napiPlatforms?.length
          ? (desiredTrustedPublisher({
              current,
              environmentOverride: cfg.environmentOverride,
              napiPlatforms,
              pkg,
              repoOverride: cfg.repoOverride,
              workflowOverride: cfg.workflowOverride,
            }) ?? provisional)
          : provisional
        const repository = `${desired.repositoryOwner}/${desired.repositoryName}`
        if (
          bindings.some(binding =>
            legacyPublisherPermissionMismatch({ binding, desired }),
          )
        ) {
          return {
            __proto__: null,
            detail:
              'existing publisher identity has a permission mismatch; use permissions mode or resolve it explicitly before apply',
            pkg,
            status: 'failed',
          }
        }
        const canonical = bindings.filter(
          binding =>
            bindingMatchesRepository(binding, repository) &&
            verifySavedState({ desired, reread: binding }).ok,
        )
        const explicitSingleTarget =
          bindings.length === 1 &&
          Boolean(
            cfg.repoOverride && cfg.workflowOverride && cfg.environmentOverride,
          )
        const stale = bindings.filter(
          binding =>
            (explicitSingleTarget &&
              !bindingMatchesRepository(binding, repository)) ||
            (bindingMatchesRepository(binding, repository) &&
              binding.workflowFilename !== undefined &&
              !canonical.includes(binding) &&
              (binding.workflowFilename === desired.workflowFilename ||
                (LEGACY_WORKFLOW_FILENAMES.includes(binding.workflowFilename) &&
                  (binding.workflowFilename === 'npm-publish.yml' ||
                    !Object.hasOwn(
                      PUBLISH_FIRST.workflows,
                      binding.workflowFilename,
                    ) ||
                    PUBLISH_FIRST.workflows[binding.workflowFilename] ===
                      desired.workflowFilename)))),
        )
        if (
          canonical.length > 1 ||
          stale.length > 1 ||
          bindings.length !== canonical.length + stale.length
        ) {
          return {
            __proto__: null,
            detail:
              'trusted-publisher rows were ambiguous; no row was changed or deleted',
            pkg,
            status: 'failed',
          }
        }
        const edits = diffTrustedPublisher({ current: canonical[0], desired })
        if (stale.length) {
          edits.push({
            field: 'trustedPublisher',
            from: stale[0]!.workflowFilename ?? '(unknown)',
            to: 'removed',
          })
        }
        if (edits.length === 0) {
          logger.substep(`${pkg}: conforms — no edits`)
          return { __proto__: null, pkg, status: 'conforms' }
        }
        if (!cfg.drive) {
          logger.log(`[dry-run] ${renderPlannedEdits(pkg, edits)}`)
          return { __proto__: null, pkg, status: 'planned' }
        }
        if (stale.length > 0) {
          return {
            __proto__: null,
            detail:
              'A superseded publisher row requires deletion; this Browse task only edits the exact selected row. No mutation was attempted.',
            pkg,
            status: 'failed',
          }
        }
        logger.log(`[authorized --drive] ${renderPlannedEdits(pkg, edits)}`)
        const authorization: TrustedPublisherTaskAuthorization = {
          packageName: pkg,
          target: {
            allowManageDistTags: desired.allowManageDistTags,
            allowNpmPublish: desired.allowNpmPublish,
            environmentName: desired.environmentName,
            repositoryName: desired.repositoryName,
            repositoryOwner: desired.repositoryOwner,
            workflowFilename: desired.workflowFilename,
          },
        }
        const mutationStarted = await applyTrustedPublisherForm(
          task,
          authorization,
          canonical[0],
        )
        if (!mutationStarted) {
          return {
            __proto__: null,
            detail: `npm trusted-publisher form did not match the authorized target. Inspect ${accessUrl(pkg)} before retrying.`,
            pkg,
            status: 'failed',
          }
        }
        let reread: TrustedPublisherReadResult
        try {
          reread = await readTrustedPublisher(task, pkg, expectedAccount)
        } catch (error) {
          return {
            __proto__: null,
            detail: `Save may have occurred; reread failed (${errorMessage(error)}). Inspect ${accessUrl(pkg)} before retrying.`,
            pkg,
            status: 'failed',
          }
        }
        const verification = verifySavedState({
          desired,
          reread: reread.current,
        })
        if (!verification.ok) {
          return {
            __proto__: null,
            detail: formatPartialSaveFailure({
              mismatches: verification.mismatches,
              url: accessUrl(pkg),
            }),
            pkg,
            status: 'failed',
          }
        }
        logger.success(
          `${pkg}: applied + verified (${desired.repositoryOwner}/${desired.repositoryName} · ${desired.workflowFilename} · ${desired.environmentName}).`,
        )
        return { __proto__: null, pkg, status: 'applied' }
      },
    )
  } catch (e) {
    return {
      __proto__: null,
      detail: errorMessage(e),
      pkg,
      status: 'failed',
    } as ApplyResult
  }
}

export async function expandVowenRegistryWorklist(): Promise<string[]> {
  const names = await readVowenRegistryWorklist()
  if (!isJsonRequested(process.argv.slice(2))) {
    logger.log(
      `--vowen-registry expanded to ${names.length} immutable, remotely owned @vowen-registry package(s).`,
    )
  }
  return names
}

export async function main(): Promise<void | ScriptResult> {
  const args = parseTrustedPublisherArgs(getScriptArgs())
  const packages = [...args.packages]
  if (args.vowenRegistry) {
    packages.push(...(await expandVowenRegistryWorklist()))
  }
  if (packages.length === 0) {
    logger.fail('No packages named.')
    logger.error(TRUSTED_PUBLISHER_USAGE)
    process.exitCode = 1
    return
  }
  if (args.mode === 'permissions') {
    return await runTrustedPublisherPermissionMode({ args, packages })
  }
  if (args.mode === 'read') {
    const rows: AccessReadRow[] = []
    for (let i = 0, { length } = packages; i < length; i += 1) {
      const pkg = packages[i]!
      try {
        // Serial per-package reads share one page session.
        // eslint-disable-next-line no-await-in-loop -- serial per-package
        const { current, state } = await withTrustedPublisherTask(
          pkg,
          async (task, expectedAccount) =>
            await readTrustedPublisher(task, pkg, expectedAccount),
        )
        rows.push({
          current,
          desired: args.repo
            ? desiredTrustedPublisher({
                current,
                environmentOverride: args.environment,
                pkg,
                repoOverride: args.repo,
                workflowOverride: args.workflow,
              })
            : undefined,
          pkg,
          state,
        })
      } catch (e) {
        rows.push({ detail: errorMessage(e), pkg, state: 'error' })
        process.exitCode = 1
      }
    }
    logger.log(renderReadTable(rows))
    return
  }
  logger.log(
    `npm trusted publishing — ${packages.length} package(s)` +
      `${args.drive ? ' [drive]' : ' [dry-run]'}`,
  )
  const napiPlatformsCache = new Map<string, Promise<readonly string[]>>()
  const resolveNapiPlatforms = (repository: string) => {
    let pending = napiPlatformsCache.get(repository)
    if (!pending) {
      pending = readPublisherNapiPlatforms(repository)
      napiPlatformsCache.set(repository, pending)
    }
    return pending
  }
  const results: ApplyResult[] = []
  for (let i = 0, { length } = packages; i < length; i += 1) {
    // Serial per-package applies share one page session.
    // eslint-disable-next-line no-await-in-loop -- serial per-package applies
    const result = await applyOne(packages[i]!, {
      drive: args.drive,
      environmentOverride: args.environment,
      repoOverride: args.repo,
      resolveNapiPlatforms,
      workflowOverride: args.workflow,
    })
    if (result.status === 'failed' || result.status === 'skipped') {
      logger.error(`${result.pkg}: ${result.status} — ${result.detail}`)
    }
    results.push(result)
  }
  logger.log('')
  logger.log(formatApplySummary(results, { drive: args.drive }))
  if (results.some(r => r.status === 'failed')) {
    process.exitCode = 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reads and mass-applies the canonical npm trusted-publisher config by driving the access page in a signed-in browser',
  help: `${TRUSTED_PUBLISHER_USAGE}

  --vowen-registry   expand to immutable, remotely owned @vowen-registry packages
  --drive             fill and save the form (apply is dry-run by default)
  permissions <pkg>   add only manageDistTags to an existing publisher
  --manage-dist-tags  required for permissions mode (dry-run by default)
  --id <id>           select one exact publisher ID in permissions mode
  --repo <owner/name> override the repository the config binds to
  --workflow <file>   override the verified workflow filename
  --environment <id> override the verified GitHub environment`,
  json: 'result',
}

// Entrypoint-guarded: importing this module (unit tests of its exported
// helpers) must not launch a browser.
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
