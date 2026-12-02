/**
 * @file Shared launch plumbing for the MCP servers that front a
 *   `node_modules/.bin` shim.
 */

import path from 'node:path'
import process from 'node:process'

/**
 * The child environment with the RUNNING node's directory on PATH.
 *
 * A `node_modules/.bin` shim is a shell script that ends in `exec node …`, so
 * it re-resolves `node` from PATH rather than inheriting the interpreter that
 * spawned it. An MCP client spawns its servers with a sanitized environment
 * that has no node on PATH, so the shim dies with `exec: node: not found` and
 * the server never reaches the protocol — measured exactly that way against
 * `chrome-devtools-mcp`. `launch-node.sh` already found a real node to run this
 * launcher; `process.execPath` is that node, so putting its directory in front
 * of PATH hands the shim the same one.
 */
export function envWithNodeOnPath(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const nodeDir = path.dirname(process.execPath)
  const current = env['PATH'] ?? ''
  return {
    ...env,
    PATH: current ? `${nodeDir}${path.delimiter}${current}` : nodeDir,
  }
}
