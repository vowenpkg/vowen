// MIT licensed. See LICENSE.vowen and provenance.json in the generated library.

/**
 * @file Indefinite-article picker — `determineArticle()` returns `'a'` or
 *   `'an'` based on the leading vowel of a word.
 */

/**
 * Determine the appropriate article (a/an) for a word.
 *
 * @example
 *   ;```typescript
 *   determineArticle('apple') // 'an'
 *   determineArticle('banana') // 'a'
 *   ```
 */
function determineArticle(word        )         {
  // Case-insensitive so `Apple` and `apple` both pick `an`. Strict
  // spelling rules can't handle silent-h / y-sound exceptions (hour,
  // user); documenting that as a known limitation rather than shipping
  // a multi-entry exception list.
  return /^[aeiou]/i.test(word) ? 'an' : 'a'
}
