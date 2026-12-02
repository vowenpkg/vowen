import crypto from 'node:crypto'
import type { BrowseTask } from '../../../browser/browse/task.mts'
import { storeCratesBrowserCredential } from './validation.mts'
import {
  invalidateCratesBrowserCredential,
  normalizeCratesCredentialNames,
} from './store.mts'
import type { CratesBrowserCredentialInput } from './store.mts'

const CRATES_ORIGIN = 'https://crates.io'
const TOKEN_LIFETIME_MS = 8 * 60 * 60 * 1000

function pageEval(task: BrowseTask, expression: string, arg?: unknown) {
  return task.call<unknown>('eval', {
    expression,
    ...(arg === undefined ? {} : { arg, selector: 'body' }),
  })
}

export async function cratesPage(task: BrowseTask) {
  const result = (await pageEval(
    task,
    `() => {
      const text = document.body?.innerText ?? '';
      const challenge = /create.*token|api token|new token/i.test(text) ? 'token'
        : /one[- ]time|verification code|authenticator|captcha|passkey|security key|touch id|biometric|sign in|log in|authentication/i.test(text) ? 'human'
        : 'unknown';
      return { origin: location.origin, tokenPage: location.pathname === '/settings/tokens/new', challenge };
    }`,
  )) as { origin?: string; tokenPage?: boolean; challenge?: string }
  return result
}

export async function handoffForCratesSignIn(
  task: BrowseTask,
  timeoutMs: number,
) {
  const result = (await task.handoff(
    'Sign in to crates.io in the task window and complete any verification challenge there. Never share a one-time code in chat.',
    timeoutMs,
  )) as { outcome?: string }
  return result.outcome
}

function validSealedEnvelope(
  value: Record<string, unknown>,
  expected: { crates: readonly string[]; expiresAt: string; label: string },
): boolean {
  return (
    value['state'] === 'sealed' &&
    value['label'] === expected.label &&
    value['origin'] === CRATES_ORIGIN &&
    value['expiresAt'] === expected.expiresAt &&
    JSON.stringify(value['crates']) ===
      JSON.stringify([...expected.crates].toSorted()) &&
    typeof value['account'] === 'string' &&
    /^[a-z0-9-]{1,100}$/iu.test(value['account']) &&
    Number.isSafeInteger(value['tokenId']) &&
    (value['tokenId'] as number) > 0 &&
    typeof value['sealedToken'] === 'string'
  )
}

export async function issueAndStoreCratesToken(
  task: BrowseTask,
  crates: readonly string[],
): Promise<boolean> {
  let normalizedCrates: string[]
  try {
    normalizedCrates = normalizeCratesCredentialNames(crates)
  } catch {
    return false
  }
  const now = Date.now()
  const expiry = now + TOKEN_LIFETIME_MS
  if (!Number.isSafeInteger(expiry) || expiry <= now) {
    return false
  }
  const page = await cratesPage(task)
  if (page.origin !== CRATES_ORIGIN || page.tokenPage !== true) {
    return false
  }
  const keyPair = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 })
  const label = crypto.randomBytes(32).toString('hex')
  const expiresAt = new Date(expiry).toISOString()
  const deadline = Date.now() + 25_000
  const publicKey = keyPair.publicKey
    .export({ type: 'spki', format: 'der' })
    .toString('base64')
  const envelope = (await pageEval(
    task,
    `async (_element, input) => {
    const allowed = ${JSON.stringify(CRATES_ORIGIN)};
    if (location.origin !== allowed || location.pathname !== '/settings/tokens/new') return {state:'failed'};
    const request = async (path, init={}) => fetch(allowed + path, {...init, credentials:'same-origin', redirect:'error', signal:AbortSignal.timeout(20000)});
    let tokenId;
    try {
      const imported = await crypto.subtle.importKey('spki', Uint8Array.from(atob(input.publicKey), c=>c.charCodeAt(0)), {name:'RSA-OAEP',hash:'SHA-256'}, false, ['encrypt']);
      const me = await request('/api/v1/me'); if (!me.ok) return {state:'authentication-required'};
      const account = (await me.json())?.user?.login;
      if (typeof account !== 'string' || !/^[a-z0-9-]{1,100}$/i.test(account)) return {state:'failed'};
      if (!Array.isArray(input.crates) || input.crates.length === 0 || input.crates.some(c=>typeof c!=='string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(c)) || new Set(input.crates).size!==input.crates.length) return {state:'failed'};
      const expiry=Date.parse(input.expiresAt); if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry-Date.now() > 8*60*60*1000) return {state:'failed'};
      if (Date.now() >= input.deadline) return {state:'failed'};
      const created = await request('/api/v1/me/tokens', {method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({api_token:{name:'vowen-trusted-publishing-'+input.label.slice(0,12), endpoint_scopes:['trusted-publishing'], crate_scopes:input.crates, expired_at:input.expiresAt}})});
      if (!created.ok) return {state:'failed'};
      const data = await created.json(); tokenId = data?.api_token?.id; const token = data?.api_token?.token;
      if (!Number.isSafeInteger(tokenId) || typeof token !== 'string' || Date.now() >= input.deadline) throw Error('invalid token response');
      const bytes = new TextEncoder().encode(token); let sealed;
      try { sealed = await crypto.subtle.encrypt({name:'RSA-OAEP',label:new TextEncoder().encode(input.label)}, imported, bytes); } finally { bytes.fill(0); }
      const lease={tokenId, label:input.label, until:Date.now()+120000, timer:undefined};
      lease.timer=setTimeout(()=>{ const current=globalThis.__vowenCratesBrowseLease; if(current?.label===input.label && Date.now()>=current.until) { globalThis.__vowenCratesBrowseLease=undefined; void request('/api/v1/me/tokens/'+current.tokenId,{method:'DELETE'}); } },120000);
      globalThis.__vowenCratesBrowseLease = lease;
      return {state:'sealed', label:input.label, account, tokenId, crates:input.crates, expiresAt:input.expiresAt, origin:location.origin, sealedToken:btoa(String.fromCharCode(...new Uint8Array(sealed)))};
    } catch {
      if (Number.isSafeInteger(tokenId)) { try { await request('/api/v1/me/tokens/'+tokenId,{method:'DELETE'}); } catch {} }
      return {state:'failed'};
    }
  }`,
    { publicKey, label, expiresAt, deadline, crates: normalizedCrates },
  )) as Record<string, unknown>
  if (!validSealedEnvelope(envelope, { crates, expiresAt, label })) {
    return false
  }
  let token = ''
  const storedInput: CratesBrowserCredentialInput = {
    token: '',
    tokenId: envelope['tokenId'] as number,
    account: envelope['account'] as string,
    crates: [...crates],
    expiresAt,
  }
  try {
    const bytes = crypto.privateDecrypt(
      {
        key: keyPair.privateKey,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
        oaepLabel: Buffer.from(label),
      },
      Buffer.from(envelope['sealedToken'], 'base64'),
    )
    try {
      token = bytes.toString('utf8')
    } finally {
      bytes.fill(0)
    }
    if (!/^cio[A-Za-z0-9_-]{20,200}$/u.test(token)) {
      throw new Error('invalid token')
    }
    storedInput.token = token
    await storeCratesBrowserCredential(storedInput)
  } catch {
    const revoked = await pageEval(
      task,
      `async (_element, id) => { if(location.origin!==${JSON.stringify(CRATES_ORIGIN)}) return false; try { const r=await fetch('/api/v1/me/tokens/'+id,{method:'DELETE',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(20000)}); return r.ok } catch { return false } }`,
      envelope['tokenId'],
    ).catch(() => false)
    const invalidated = await invalidateCratesBrowserCredential({
      tokenId: envelope['tokenId'],
      account: envelope['account'],
      crates: normalizedCrates,
    }).then(
      () => true,
      () => false,
    )
    if (!revoked || !invalidated) {
      storedInput.token = ''
      throw new Error('Crates credential cleanup could not be verified.')
    }
    storedInput.token = ''
    return false
  } finally {
    token = ''
  }
  const committed = await pageEval(
    task,
    `(_element, label) => { const lease=globalThis.__vowenCratesBrowseLease; if(location.origin!==${JSON.stringify(CRATES_ORIGIN)} || lease?.label!==label) return false; clearTimeout(lease.timer); globalThis.__vowenCratesBrowseLease=undefined; return true }`,
    label,
  )
  if (committed !== true) {
    const revoked = await pageEval(
      task,
      `async (_element, id) => { if(location.origin!==${JSON.stringify(CRATES_ORIGIN)}) return false; try { const r=await fetch('/api/v1/me/tokens/'+id,{method:'DELETE',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(20000)}); return r.ok } catch { return false } }`,
      storedInput.tokenId,
    ).catch(() => false)
    const invalidated = await invalidateCratesBrowserCredential(
      storedInput,
    ).then(
      () => true,
      () => false,
    )
    if (revoked !== true || !invalidated) {
      storedInput.token = ''
      throw new Error('Crates credential cleanup could not be verified.')
    }
    storedInput.token = ''
    return false
  }
  storedInput.token = ''
  return true
}

export async function configureTrustedPublisherInPage(
  task: BrowseTask,
  input: {
    crate: string
    environmentName: string
    repositoryName: string
    repositoryOwner: string
    workflowFilename: string
  },
): Promise<boolean> {
  if (
    !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(input.crate) ||
    !/^[A-Za-z0-9_.-]{1,100}$/u.test(input.repositoryName) ||
    !/^[A-Za-z0-9_.-]{1,255}$/u.test(input.workflowFilename) ||
    input.environmentName.length > 100 ||
    /[\u0000-\u001f]/u.test(input.environmentName) ||
    !/^[A-Za-z0-9_.-]{1,100}$/u.test(input.repositoryOwner)
  ) {
    return false
  }
  const result = (await pageEval(
    task,
    `async (_element, input) => {
    if(location.origin!=='https://crates.io' || location.pathname!=='/crates/'+encodeURIComponent(input.crate)+'/settings') return {state:'failed'};
    const endpoint='/api/v1/trusted_publishing/github_configs';
    try {
      const list=async()=>{const r=await fetch(endpoint+'?crate='+encodeURIComponent(input.crate),{credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(20000)}); if(!r.ok) throw Error(); return (await r.json()).github_configs ?? []};
      const expected={crate:input.crate,environment:input.environmentName||null,repository_name:input.repositoryName,repository_owner:input.repositoryOwner,workflow_filename:input.workflowFilename};
      const same=x=>x.crate===expected.crate && (x.environment??null)===expected.environment && x.repository_name===expected.repository_name && x.repository_owner===expected.repository_owner && x.workflow_filename===expected.workflow_filename;
      const before=await list(); if(before.some(same)) return {state:'configured'};
      const r=await fetch(endpoint,{method:'POST',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'content-type':'application/json'},body:JSON.stringify({github_config:expected})}); if(!r.ok) return {state:'failed'};
      const created=(await r.json()).github_config; if(!created?.id) return {state:'failed'};
      const after=await list(); return after.some(x=>x.id===created.id && same(x)) ? {state:'configured'} : {state:'failed'};
    } catch { return {state:'failed'} }
  }`,
    input,
  )) as Record<string, unknown>
  return result['state'] === 'configured'
}
