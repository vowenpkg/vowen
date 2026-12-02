/**
 * @file Explicit transition-guarded state machine helper for `.vowen/scripts/`.
 */

export interface StateMachine<S extends string> {
  readonly current: () => S
  readonly canTransition: (nextState: S) => boolean
  readonly transition: (nextState: S) => boolean
  readonly assertTransition: (nextState: S, context?: string) => void
}

export function createStateMachine<S extends string>(
  initialState: S,
  transitions: Readonly<Record<S, readonly S[]>>,
): StateMachine<S> {
  let state: S = initialState
  return Object.freeze({
    current: () => state,
    canTransition: (nextState: S): boolean =>
      transitions[state]?.includes(nextState) ?? false,
    transition: (nextState: S): boolean => {
      if (!(transitions[state]?.includes(nextState) ?? false)) {
        return false
      }
      state = nextState
      return true
    },
    assertTransition: (nextState: S, context?: string): void => {
      if (!(transitions[state]?.includes(nextState) ?? false)) {
        throw new Error(
          `Invalid state transition${context ? ` (${context})` : ''}: ${state} -> ${nextState}.`,
        )
      }
      state = nextState
    },
  })
}
