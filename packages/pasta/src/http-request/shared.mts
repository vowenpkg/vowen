// MIT licensed. See LICENSE in the generated library.

/**
 * @file Private lazy loaders for the Node.js modules used by the
 *   `http-request/*` leaves. The `shared.ts` filename keeps this module out of
 *   the generated package.json `exports` map (the `dist/**\/shared.*` ignore
 *   pattern in `scripts/repo/package-exports.config.mts` filters it out), so it
 *   is not part of the public surface — it exists only as a re-export shim so
 *   existing siblings keep working unchanged. New code should import the
 *   canonical helpers directly:
 *
 *   - `getNodeCrypto` from `@vowen/utilities/node/crypto`
 *   - `getNodeFs` from `@vowen/utilities/node/fs`
 *   - `getNodeHttp` from `@vowen/utilities/node/http`
 *   - `getNodeHttps` from `@vowen/utilities/node/https`
 */

export { getNodeCrypto as getCrypto } from '../node/crypto.mts'
export { getNodeFs as getFs } from '../node/fs.mts'
export { getNodeHttp as getHttp } from '../node/http.mts'
export { getNodeHttps as getHttps } from '../node/https.mts'
