import crypto from 'node:crypto'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { BROWSER_BRIDGE_EXTENSION_ID } from '../../ai/browser/bridge/policy.mts'
import { withExistingBrowserSessionPage } from '../../mcp/chrome/session/run.mts'
import { chromeExtensionsDetailsUrl } from './chrome-target.mts'

export {
  CHROME_EXTENSIONS_PAGE,
  chromeExtensionsDetailsUrl,
} from './chrome-target.mts'

export function chromeNavigatorPanelUrl(
  options: { extensionId?: string | undefined } = {},
): string {
  const extensionId = options.extensionId ?? BROWSER_BRIDGE_EXTENSION_ID
  return `chrome-extension://${extensionId}/panel.html`
}

const CHROME_CALL_TIMEOUT_MS = 5000
const CHROME_RESULT_ATTEMPTS = 10
const CHROME_RESULT_DELAY_SECONDS = 0.1
const CHROME_RESULT_KEY = 'socketKeelBridgeMaintenance'
const CHROME_LEASE_KEY = `${CHROME_RESULT_KEY}Lease`
const CHROME_FAILURE_CODES = new Set([
  'CHROME_AUTOMATION_UNAVAILABLE',
  'CHROME_CONTEXT_CHANGED',
  'CHROME_EXTENSIONS_PAGE_AMBIGUOUS',
  'CHROME_MAINTENANCE_BUSY',
  'CHROME_NOT_RUNNING',
  'CHROME_RESULT_TIMEOUT',
  'EXTENSIONS_PAGE_NOT_OPEN',
])

export interface ChromeBrowserBridgeState {
  available: boolean
  errors: string[]
  loaded: boolean
  reloaded: boolean
  state?: string | undefined
  version?: string | undefined
}

function unavailableChromeBridge(code: string): ChromeBrowserBridgeState {
  return { available: false, errors: [code], loaded: false, reloaded: false }
}

export function chromeBridgeResultExpression(
  requestId: string,
  options: { cancel?: boolean | undefined } = {},
): string {
  const opts = { __proto__: null, ...options } as typeof options
  const cancel = opts.cancel ?? false
  const key = JSON.stringify(`${CHROME_RESULT_KEY}:${requestId}`)
  const lease = JSON.stringify(CHROME_LEASE_KEY)
  return `(() => {
    const key = ${key};
    const owner = globalThis[${lease}];
    const result = globalThis[key];
    if (!${String(cancel)} && owner?.resultKey === key && owner.expiresAt > Date.now() && result?.pending) return 'PENDING';
    delete globalThis[key];
    if (owner?.resultKey === key) delete globalThis[${lease}];
    if (${String(cancel)}) return 'CANCELLED';
    if (owner?.resultKey !== key || owner.expiresAt <= Date.now() || !result || result.pending) return 'CHROME_RESULT_TIMEOUT';
    return JSON.stringify(result);
  })()`
}

export function chromeBridgeMaintenanceExpression(
  operation: 'enable' | 'inspect' | 'reload',
  requestId: string,
): string {
  const key = JSON.stringify(`${CHROME_RESULT_KEY}:${requestId}`)
  const leaseKey = JSON.stringify(CHROME_LEASE_KEY)
  const extensionId = JSON.stringify(BROWSER_BRIDGE_EXTENSION_ID)
  return `(() => {
    const key = ${key};
    const previous = globalThis[${leaseKey}];
    if (previous?.expiresAt > Date.now()) return 'CHROME_MAINTENANCE_BUSY';
    if (typeof previous?.resultKey === 'string' && previous.resultKey.startsWith(${JSON.stringify(`${CHROME_RESULT_KEY}:`)})) delete globalThis[previous.resultKey];
    const lease = { resultKey: key, expiresAt: Date.now() + ${CHROME_CALL_TIMEOUT_MS} };
    globalThis[${leaseKey}] = lease;
    globalThis[key] = { pending: true };
    function active() {
      if (globalThis[${leaseKey}] !== lease) return false;
      if (Date.now() < lease.expiresAt) return true;
      delete globalThis[key];
      delete globalThis[${leaseKey}];
      return false;
    }
    function finish(result) {
      if (active()) globalThis[key] = result;
    }
    function failure(code) {
      finish({ available: true, loaded: false, reloaded: false, errors: [String(code).slice(0, 512)] });
    }
    function inspect(reloaded, enabledAttempted = false) {
      try {
        chrome.developerPrivate.getExtensionInfo(${extensionId}, info => {
          try {
            if (!active()) return;
            const error = chrome.runtime.lastError;
            if (error || !info) { failure(error?.message || 'EXTENSION_NOT_INSTALLED'); return; }
            if (${JSON.stringify(operation)} === 'enable' && info.state !== 'ENABLED') {
              if (enabledAttempted) { failure('EXTENSION_NOT_ENABLED'); return; }
              const setEnabled = chrome.management?.setEnabled;
              if (typeof setEnabled !== 'function') { failure('CHROME_ENABLE_API_UNAVAILABLE'); return; }
              Promise.resolve(setEnabled.call(chrome.management, ${extensionId}, true)).then(
                () => { if (active()) inspect(false, true); },
                error => failure(error?.message || 'CHROME_ENABLE_FAILED')
              );
              return;
            }
            if (${JSON.stringify(operation)} === 'reload' && !reloaded) {
              if (info.state !== 'ENABLED') { failure('EXTENSION_NOT_ENABLED'); return; }
              chrome.developerPrivate.reload(${extensionId}, {}, () => {
                if (!active()) return;
                const error = chrome.runtime.lastError;
                if (error) failure(error.message);
                else inspect(true);
              });
              return;
            }
            finish({
              available: true, loaded: info.state === 'ENABLED', reloaded,
              state: info.state, version: info.version,
              errors: [...(info.runtimeErrors || []), ...(info.manifestErrors || [])].slice(-10).map(error => String(error.message).slice(0, 512))
            });
          } catch { failure('CHROME_EXTENSION_API_UNAVAILABLE'); }
        });
      } catch { failure('CHROME_EXTENSION_API_UNAVAILABLE'); }
    }
    try { inspect(false); }
    catch { failure('CHROME_EXTENSION_API_UNAVAILABLE'); }
    return 'REQUESTED';
  })()`
}

export function parseChromeBrowserBridgeState(
  value: string,
): ChromeBrowserBridgeState {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return unavailableChromeBridge('CHROME_RESULT_INVALID')
  }
  if (
    !isPlainObject(parsed) ||
    typeof parsed['available'] !== 'boolean' ||
    typeof parsed['loaded'] !== 'boolean' ||
    typeof parsed['reloaded'] !== 'boolean' ||
    !Array.isArray(parsed['errors']) ||
    !parsed['errors'].every(error => typeof error === 'string') ||
    (parsed['state'] !== undefined && typeof parsed['state'] !== 'string') ||
    (parsed['version'] !== undefined && typeof parsed['version'] !== 'string')
  ) {
    return unavailableChromeBridge('CHROME_RESULT_INVALID')
  }
  return {
    available: parsed['available'],
    errors: parsed['errors'].slice(-10).map(error => error.slice(0, 512)),
    loaded: parsed['loaded'],
    reloaded: parsed['reloaded'],
    state: parsed['state'],
    version: parsed['version'],
  }
}

async function maintainChromeBrowserBridge(
  operation: 'enable' | 'inspect' | 'reload',
): Promise<ChromeBrowserBridgeState> {
  try {
    return await withExistingBrowserSessionPage(
      chromeExtensionsDetailsUrl(),
      async evaluate => {
        const requestId = crypto.randomUUID()
        let output: unknown
        try {
          output = await evaluate(
            chromeBridgeMaintenanceExpression(operation, requestId),
          )
          if (output === 'REQUESTED') {
            for (
              let attempt = 0;
              attempt < CHROME_RESULT_ATTEMPTS;
              attempt += 1
            ) {
              await new Promise(resolve =>
                setTimeout(resolve, CHROME_RESULT_DELAY_SECONDS * 1000),
              )
              output = await evaluate(chromeBridgeResultExpression(requestId))
              if (output !== 'PENDING') {
                break
              }
            }
            if (output === 'PENDING') {
              output = 'CHROME_RESULT_TIMEOUT'
            }
          }
          if (typeof output !== 'string') {
            return unavailableChromeBridge('CHROME_RESULT_INVALID')
          }
          return CHROME_FAILURE_CODES.has(output)
            ? unavailableChromeBridge(output)
            : parseChromeBrowserBridgeState(output)
        } finally {
          await evaluate(
            chromeBridgeResultExpression(requestId, { cancel: true }),
          ).catch(() => undefined)
        }
      },
    )
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? Reflect.get(error, 'code')
        : undefined
    return unavailableChromeBridge(
      typeof code === 'string' && CHROME_FAILURE_CODES.has(code)
        ? code
        : 'CHROME_AUTOMATION_UNAVAILABLE',
    )
  }
}

export async function inspectChromeBrowserBridge(): Promise<ChromeBrowserBridgeState> {
  return await maintainChromeBrowserBridge('inspect')
}

export async function enableChromeBrowserBridge(): Promise<ChromeBrowserBridgeState> {
  return await maintainChromeBrowserBridge('enable')
}

export async function reloadChromeBrowserBridge(): Promise<ChromeBrowserBridgeState> {
  return await maintainChromeBrowserBridge('reload')
}
