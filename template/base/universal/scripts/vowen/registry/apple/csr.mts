import { DEVELOPER_ID_COMMON_NAME } from './developer-id-plan.mts'
import { validateDeveloperIdSubjectEmail } from './identity.mts'

export function buildCsrConfig(subjectEmail: string): string {
  return `[req]\nprompt = no\ndistinguished_name = subject\n[subject]\nemailAddress = ${validateDeveloperIdSubjectEmail(subjectEmail)}\nCN = ${DEVELOPER_ID_COMMON_NAME}\n`
}
