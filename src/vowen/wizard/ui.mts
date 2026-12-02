import { createElement, insert, spread } from '@opentui/solid'
import { onCleanup, untrack } from 'solid-js/dist/solid.js'
export function clearRef(ref: { current: unknown }, node: unknown) {
  if (ref.current === node) {
    ref.current = null
  }
}
export function ui(
  type: string,
  props: Record<string, unknown> | (() => Record<string, unknown>),
  ...children: unknown[]
) {
  const node = createElement(type)
  const values = () => (typeof props === 'function' ? props() : props)
  const ref = untrack(() => values().ref) as { current: unknown } | undefined
  if (ref) {
    ref.current = node
    onCleanup(() => {
      clearRef(ref, node)
    })
  }
  spread(
    node,
    () => {
      return Object.fromEntries(
        Object.entries(values()).filter(([key]) => key !== 'ref'),
      )
    },
    true,
  )
  for (const child of children) {
    insert(node, child, null)
  }
  return node
}
