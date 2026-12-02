# ste-language-guard

Stop guard. Applies Google developer tone guidance to replies, with ASD-STE100
notes as a secondary reference. The hook checks an approved-word list and
signals possible voice or sentence-length issues.

## Two tiers

- **Categorical bans** - non-STE filler words that are never STE-compliant.
  These block at turn-end; the word itself is the defect. Delete the word.
- **Heuristics** - passive voice, long sentences, progressive forms. These
  can over-fire on legitimate sentences; they report as a nudge. The writer
  judges whether a rewrite is needed.

Categorical word matches block at turn-end. Heuristic matches emit one short
note per turn, even when several patterns match.

## Tone guidance

Use Google's [voice and tone guide](https://developers.google.com/style/tone)
as the primary reference. It favors clear, conversational, respectful writing
and warns against choppy or long-winded sentences. The [STE prose notes](.claude/skills/vowen/prose/SKILL.md)
provide supporting guidance on active voice, simple tenses, and sentence length.

## Patterns

Four detection patterns, defined in `patterns.mts`:

| Pattern            | Type                | Rule                                                                                |
| ------------------ | ------------------- | ----------------------------------------------------------------------------------- |
| `NON_STE_WORDS`    | categorical (block) | STE approved-word principle - filler words like "obviously", "basically", "perhaps" |
| `PASSIVE_VOICE`    | heuristic (nudge)   | STE Rule 3.1 - active voice preferred                                               |
| `LONG_SENTENCE`    | heuristic (nudge)   | STE Rule 1.1 - 20 words procedures, 25 descriptions                                 |
| `PROGRESSIVE_FORM` | heuristic (nudge)   | STE Rule 3.2 - simple present over present progressive                              |

## Heuristics stay advisory

The passive-voice regex matches adjectives ("it is configured") and state
descriptions ("the build was green"). The hook reports one concise style note
and does not list every match or quote the reply.

## Correction path

`.claude/skills/vowen/prose/SKILL.md` - STE notes with approved-word
substitutions, one-topic-per-sentence guidance, and examples.

## Global

The language standard applies to every session, not just vowen-managed repos.
