import type { SourceDisposition } from './types.mts'

export const WRITING_POLICY_SOURCES = Object.freeze([
  {
    id: 'G-scope',
    label: 'Google developer documentation style guide',
    reference: 'https://developers.google.com/style',
    decision:
      'Use as the software documentation baseline. Explicit project requirements remain controlling.',
  },
  {
    id: 'G-tone',
    label: 'Google voice and tone',
    reference: 'https://developers.google.com/style/tone',
    decision: 'Use natural, direct prose. Vowen owns stricter reply budgets.',
  },
  {
    id: 'G-access',
    label: 'Google accessibility guidance',
    reference: 'https://developers.google.com/style/accessibility',
    decision:
      'Apply relevant text and rendered-document requirements by surface.',
  },
  {
    id: 'G-global',
    label: 'Google global audience guidance',
    reference: 'https://developers.google.com/style/translation',
    decision: 'Use clear terminology and reduce cultural ambiguity.',
  },
  {
    id: 'G-word',
    label: 'Google word list',
    reference: 'https://developers.google.com/style/word-list',
    decision:
      'Use selected terms. Exact API and product spellings remain authoritative.',
  },
  {
    id: 'G-tense',
    label: 'Google tense guidance',
    reference: 'https://developers.google.com/style/tense',
    decision:
      'Use present tense for general behavior and preserve actual event timing.',
  },
  {
    id: 'G-pronouns',
    label: 'Google pronoun guidance',
    reference: 'https://developers.google.com/style/pronouns',
    decision:
      'Use clear references and respectful address. Allow first-person agent reporting.',
  },
  {
    id: 'G-procedures',
    label: 'Google procedure guidance',
    reference: 'https://developers.google.com/style/procedures',
    decision:
      'Use bounded actions, ordered steps, prerequisites, and clear results.',
  },
  {
    id: 'G-code',
    label: 'Google code-in-text guidance',
    reference: 'https://developers.google.com/style/code-in-text',
    decision:
      'Use exact technical formatting. Vowen owns repository entrypoint rules.',
  },
  {
    id: 'G-numbers',
    label: 'Google number guidance',
    reference: 'https://developers.google.com/style/numbers',
    decision:
      'Use numerals for versions and quantities. Vowen adds comparison labels.',
  },
  {
    id: 'G-dates',
    label: 'Google date and time guidance',
    reference: 'https://developers.google.com/style/dates-times',
    decision: 'Use unambiguous human and machine representations.',
  },
  {
    id: 'G-headings',
    label: 'Google heading guidance',
    reference: 'https://developers.google.com/style/headings',
    decision:
      'Use descriptive document hierarchy. Routine replies need no headings.',
  },
  {
    id: 'G-lists',
    label: 'Google list guidance',
    reference: 'https://developers.google.com/style/lists',
    decision: 'Use appropriate ordering and parallel structure.',
  },
  {
    id: 'G-tables',
    label: 'Google table guidance',
    reference: 'https://developers.google.com/style/tables',
    decision: 'Use clear comparisons and use tables only when useful.',
  },
  {
    id: 'G-links',
    label: 'Google cross-reference guidance',
    reference: 'https://developers.google.com/style/cross-references',
    decision: 'Use meaningful links and destination context.',
  },
  {
    id: 'G-ui',
    label: 'Google UI element guidance',
    reference: 'https://developers.google.com/style/ui-elements',
    decision: 'Use accurate labels and clear interaction context.',
  },
  {
    id: 'G-notices',
    label: 'Google notice guidance',
    reference: 'https://developers.google.com/style/notices',
    decision:
      'Use relevant notices that prevent errors. Do not add unsolicited warnings.',
  },
  {
    id: 'STE',
    label: 'Selected Simplified Technical English principles',
    reference:
      'https://www.asd-ste100.org/ and https://www.asd-ste100.org/faq.html',
    decision:
      'Use selected clarity principles. Do not claim full dictionary or grammar compliance.',
  },
  {
    id: 'F',
    label: 'Vowen requirements',
    reference: 'docs/vowen/agents.md/prose-style-and-doctrine.md',
    decision:
      'Use exact values, evidence, universal readability, concise replies, and shared enforcement.',
  },
] satisfies readonly SourceDisposition[])
