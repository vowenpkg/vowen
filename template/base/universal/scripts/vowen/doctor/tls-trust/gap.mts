/**
 * @file Diagnose and repair persistent TLS trust setup.
 */

import { inspectTlsTrust, installTlsTrust } from '../../setup/tls/run.mts'
import type { TlsTrustFinding } from '../../setup/tls/run.mts'
import type { DoctorFinding } from '../catalog/gap.mts'

export async function diagnoseTlsTrustGap(
  options: {
    fix?: boolean | undefined
    homeDir?: string | undefined
  } = {},
): Promise<DoctorFinding[]> {
  const config = { __proto__: null, fix: false, ...options }
  let result = await inspectTlsTrust({ homeDir: config.homeDir })
  if (config.fix && result.findings.some(finding => finding.fixable)) {
    await installTlsTrust({ homeDir: config.homeDir })
    result = await inspectTlsTrust({ homeDir: config.homeDir })
  }
  return result.findings.map(toDoctorFinding)
}

function toDoctorFinding(finding: TlsTrustFinding): DoctorFinding {
  return {
    fix: finding.fix,
    fixable: finding.fixable,
    saw: finding.saw,
    what: finding.what,
    wanted: finding.wanted,
    where: finding.where,
  }
}
