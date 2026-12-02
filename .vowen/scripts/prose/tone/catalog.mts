export interface ToneQuestion {
  readonly labels: readonly string[]
  readonly prompt: string
}

export interface ToneQuestionCatalog {
  readonly [key: string]: ToneQuestion
}

export const TONE_CATALOG_VERSION = '1'

export const TONE_QUESTIONS: ToneQuestionCatalog = {
  clarity: {
    labels: ['clear', 'ambiguous', 'missing-context'],
    prompt:
      'Classify whether the selected prose communicates its literal meaning clearly.',
  },
  constructiveness: {
    labels: [
      'actionable',
      'informational',
      'dismissive',
      'insufficient-context',
    ],
    prompt:
      'Classify the wording as actionable, informational, dismissive, or insufficient-context.',
  },
  literalness: {
    labels: ['literal', 'figurative', 'sarcastic', 'insufficient-context'],
    prompt:
      'Classify the wording only. Do not infer the author identity, competence, or intent.',
  },
  tension: {
    labels: [
      'measured',
      'confrontational',
      'personally-hostile',
      'insufficient-context',
    ],
    prompt:
      'Classify wording tension. Direct technical disagreement and warnings can be measured.',
  },
}

export function validateCustomToneQuestions(
  questions: ToneQuestionCatalog,
): void {
  const entries = Object.entries(questions)
  if (entries.length > 12) {
    throw new TypeError(
      'Tone catalog failed. Where: custom classifiers. Saw: more than 12 classifiers. Wanted: at most 12. Fix: remove classifiers.',
    )
  }
  const uniqueLabels = new Set<string>()
  for (const [key, question] of entries) {
    validateToneQuestionKey(key)
    validateToneQuestionFields(question)
    validateToneQuestionLabels(question)
    for (
      let index = 0, { length } = question.labels;
      index < length;
      index += 1
    ) {
      uniqueLabels.add(question.labels[index]!)
    }
    validateToneQuestionPrompt(question)
  }
  if (uniqueLabels.size > 12) {
    throw new TypeError(
      'Tone catalog failed. Where: classifier labels. Saw: more than 12 unique labels. Wanted: at most 12. Fix: consolidate labels.',
    )
  }
}

function validateToneQuestionFields(question: ToneQuestion): void {
  if (
    Object.keys(question).some(
      field => field !== 'labels' && field !== 'prompt',
    )
  ) {
    throw new TypeError(
      'Tone catalog failed. Where: classifier fields. Saw: an unsupported field. Wanted: labels and prompt only. Fix: remove the extra field.',
    )
  }
}

function validateToneQuestionKey(key: string): void {
  if (
    key === '__proto__' ||
    key === 'constructor' ||
    key === 'prototype' ||
    !/^[a-z][a-z0-9-]{0,63}$/u.test(key)
  ) {
    throw new TypeError(
      'Tone catalog failed. Where: classifier key. Saw: an invalid or prototype key. Wanted: a plain stable key. Fix: rename the classifier.',
    )
  }
}

function validateToneQuestionLabels(question: ToneQuestion): void {
  if (
    question.labels.length < 2 ||
    question.labels.length > 12 ||
    new Set(question.labels).size !== question.labels.length ||
    question.labels.some(
      label =>
        typeof label !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/u.test(label),
    )
  ) {
    throw new TypeError(
      'Tone catalog failed. Where: classifier labels. Saw: an invalid label set. Wanted: 2 to 12 unique labels. Fix: revise the labels.',
    )
  }
}

function validateToneQuestionPrompt(question: ToneQuestion): void {
  // Reject executable markup, tool instructions, and URLs.
  const unsafePrompt =
    /(?:<script|<tool|\b(?:browser|shell|tool)\s*:|https?:\/\/)/iu
  if (
    typeof question.prompt !== 'string' ||
    question.prompt.length === 0 ||
    question.prompt.length > 1000 ||
    unsafePrompt.test(question.prompt)
  ) {
    throw new TypeError(
      'Tone catalog failed. Where: classifier prompt. Saw: an invalid prompt. Wanted: bounded plain text. Fix: remove URLs, scripts, tools, or excess text.',
    )
  }
}
