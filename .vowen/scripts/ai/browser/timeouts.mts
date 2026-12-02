/*
 * @file Browser-interaction timeouts, in ONE place.
 *
 *   Playwright's default is 30s per action, which is the wrong number for
 *   everything the vowen does with a browser: a control the flow depends on
 *   should fail in seconds so the operator sees a reason, and a best-effort
 *   click should not stall a flow that already succeeded another way.
 *
 *   These constants keep browser patience in one place. A reader learns the
 *   intent from the name rather than guessing from a duration.
 */

/**
 * A click the flow NEEDS to land, on a control that may still be rendering.
 *
 * Long enough for a slow page paint on a cold profile, short enough that a
 * genuinely missing control reports rather than hangs.
 */
export const REQUIRED_CLICK_TIMEOUT_MS = 10_000

/**
 * A click that is a SECOND attempt at something already done another way.
 *
 * Deliberately short. The caller has a working path and is only covering a
 * page that arms its handler on a real pointer event; waiting longer would
 * trade a fixed problem for a stalled flow. Used by the device-code field
 * focus, where `focus()` has already placed the caret.
 */
export const BEST_EFFORT_CLICK_TIMEOUT_MS = 2000
