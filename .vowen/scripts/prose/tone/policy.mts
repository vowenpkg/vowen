export const TONE_REMINDER_CONFIDENCE = 0.85

export function toneReminder(
  labels: Readonly<Record<string, string>>,
  confidence: number,
): string | undefined {
  if (confidence < TONE_REMINDER_CONFIDENCE) {
    return undefined
  }
  if (labels['tension'] === 'personally-hostile') {
    return 'Review wording that targets a person. State the technical problem and the required action.'
  }
  if (labels['constructiveness'] === 'dismissive') {
    return 'Review dismissive wording. State the evidence and the required action.'
  }
  if (labels['literalness'] === 'sarcastic') {
    return 'Review sarcastic wording. Use literal technical language.'
  }
  if (labels['clarity'] === 'ambiguous') {
    return 'Review ambiguous wording. State one concrete action or finding per sentence.'
  }
  return undefined
}
