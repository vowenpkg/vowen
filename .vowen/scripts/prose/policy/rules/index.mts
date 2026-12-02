import { ACCESSIBILITY_RULES } from './accessibility.mts'
import { AGENT_RULES } from './agent.mts'
import { EVIDENCE_RULES } from './evidence.mts'
import { GOVERNANCE_RULES } from './governance.mts'
import { LANGUAGE_RULES } from './language.mts'
import { NUMBER_RULES } from './numbers.mts'
import { SCOPE_RULES } from './scope.mts'
import { STRUCTURE_RULES } from './structure.mts'
import { TECHNICAL_RULES } from './technical.mts'

export const WRITING_POLICY_RULES = Object.freeze([
  ...SCOPE_RULES,
  ...AGENT_RULES,
  ...LANGUAGE_RULES,
  ...NUMBER_RULES,
  ...STRUCTURE_RULES,
  ...ACCESSIBILITY_RULES,
  ...TECHNICAL_RULES,
  ...EVIDENCE_RULES,
  ...GOVERNANCE_RULES,
])
