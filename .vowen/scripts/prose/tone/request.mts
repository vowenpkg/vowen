import { TONE_CATALOG_VERSION, TONE_QUESTIONS } from './catalog.mts'
import { createChoiceQuestion } from '../../ai/typed-judgment/questions.mts'
import type { ToneMode, ToneSurface } from './types.mts'

export function buildToneRequest(
  text: string,
  surface: ToneSurface,
  mode: ToneMode,
) {
  const manual = mode === 'manual'
  return {
    __proto__: null,
    profile: manual ? ('explicit-v1' as const) : ('hook-v1' as const),
    provenance: manual ? ('explicit' as const) : ('hook' as const),
    questions: Object.fromEntries(
      Object.entries(TONE_QUESTIONS).map(([key, question]) => [
        key,
        createChoiceQuestion(
          `Classify ${key} for state.text on the state.surface writing surface.`,
          Object.fromEntries(
            question.labels.map(label => [
              toneWireLabel(label),
              `The selected wording matches ${label}.`,
            ]),
          ),
          { statePaths: ['surface', 'text'] },
        ),
      ]),
    ),
    revision: `vowen_tone_${TONE_CATALOG_VERSION}`,
    state: { surface, text },
  }
}

export function toneWireLabel(label: string): string {
  return label.replaceAll('-', '_')
}
