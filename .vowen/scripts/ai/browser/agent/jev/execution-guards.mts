import {
  browserJevActionSpace,
  browserJevOperationNeedsTarget,
} from './action-space.mts'
import type {
  BrowserJevObservation,
  BrowserJevPreparedAction,
  BrowserJevSelection,
} from './types.mts'

export function prepareManualBrowserJevAction(
  selection: BrowserJevSelection,
  observation: BrowserJevObservation,
  options?: { text?: string | undefined } | undefined,
): BrowserJevPreparedAction {
  const configuration = { __proto__: null, ...options }
  const { text } = configuration

  if (selection.status !== 'advice' || !selection.operation) {
    throw new Error(
      'Browser JEV action is not ready. Where: decision. Saw: a non-advisory result; wanted a high-confidence manual action. Fix: obtain manual review or a new observation.',
    )
  }
  if (
    browserJevOperationNeedsTarget(selection.operation) !==
    (selection.targetId !== undefined)
  ) {
    throw new Error(
      'Browser JEV action is incomplete. Where: selected target. Saw: an incompatible target shape; wanted a target only for target operations. Fix: repeat the judgment.',
    )
  }
  if ((selection.operation === 'TYPE_TEXT') !== (text !== undefined)) {
    throw new Error(
      'Browser JEV action text is invalid. Where: manual action. Saw: missing or unexpected text; wanted generated text only for TYPE_TEXT. Fix: use the bounded text helper.',
    )
  }
  const target = selection.targetId
    ? observation.nodes.find(node => node.id === selection.targetId)
    : undefined
  if (selection.targetId && !target) {
    throw new Error(
      'Browser JEV target is missing. Where: observed node set. Saw: a target outside the current snapshot; wanted a locally observed target. Fix: repeat the judgment from a fresh snapshot.',
    )
  }
  return Object.freeze({
    documentId: observation.documentId,
    freshnessToken: observation.freshnessToken,
    operation: selection.operation,
    sessionId: observation.sessionId,
    sessionRevision: observation.sessionRevision,
    ...(selection.targetId ? { targetId: selection.targetId } : {}),
    ...(target ? { targetFrameId: target.frameId } : {}),
    ...(text === undefined ? {} : { text }),
  })
}

export function revalidateManualBrowserJevAction(
  action: BrowserJevPreparedAction,
  fresh: BrowserJevObservation,
): boolean {
  if (
    action.sessionId !== fresh.sessionId ||
    action.sessionRevision !== fresh.sessionRevision ||
    action.documentId !== fresh.documentId ||
    action.freshnessToken !== fresh.freshnessToken
  ) {
    return false
  }
  if (!browserJevOperationNeedsTarget(action.operation)) {
    return action.targetId === undefined
  }
  const target = (
    browserJevActionSpace(fresh).targets[action.operation] ?? []
  ).find(node => node.id === action.targetId)
  return (
    target !== undefined &&
    target.frameId === action.targetFrameId &&
    target.geometry.height > 0 &&
    target.geometry.width > 0 &&
    !target.occluded
  )
}
