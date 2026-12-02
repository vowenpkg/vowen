/**
 * @file Validate Slack tool arguments before credential lookup or requests.
 */

import { SLACK_TOOL_NAMES } from './tools.mts'

export function slackCountIsValid(value: unknown, maximum: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= maximum
  )
}

export function assertSlackCount(value: number, maximum: number): void {
  if (!slackCountIsValid(value, maximum)) {
    throw new RangeError(
      `Invalid Slack count. Where: request arguments. Saw: out-of-range count; wanted an integer from 1 to ${maximum}. Fix: pass a bounded integer.`,
    )
  }
}

function nonemptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function slackChannelIdIsValid(value: unknown): value is string {
  return typeof value === 'string' && /^[CGD][A-Z0-9]+$/u.test(value)
}

function channelProblem(args: Record<string, unknown>): string | undefined {
  return slackChannelIdIsValid(args['channel'])
    ? undefined
    : 'channel must be a Slack channel ID.'
}

function referenceProblem(args: Record<string, unknown>): string | undefined {
  if (!nonemptyText(args['url'])) {
    return 'url must be a Slack permalink or channel ID.'
  }
  if (
    args['ts'] !== undefined &&
    (typeof args['ts'] !== 'string' || !/^\d+\.\d+$/u.test(args['ts']))
  ) {
    return 'ts must be a Slack timestamp string.'
  }
  return undefined
}

function countProblem(
  args: Record<string, unknown>,
  key: string,
  maximum: number,
): string | undefined {
  return args[key] === undefined || slackCountIsValid(args[key], maximum)
    ? undefined
    : `${key} must be an integer from 1 to ${maximum}.`
}

function usersProblem(args: Record<string, unknown>): string | undefined {
  return Array.isArray(args['ids']) &&
    args['ids'].length <= 100 &&
    args['ids'].every(
      id => typeof id === 'string' && /^[UW][A-Z0-9]+$/u.test(id),
    )
    ? undefined
    : 'ids must contain at most 100 Slack user ID strings.'
}

export function slackToolArgumentsProblem(
  name: string,
  args: unknown,
): string | undefined {
  if (!SLACK_TOOL_NAMES.has(name)) {
    return 'Unknown Slack tool. Fix: select a tool from tools/list.'
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return 'Slack tool arguments must be an object.'
  }
  const values = args as Record<string, unknown>
  if (name === 'post_message' || name === 'reply_to_thread') {
    if (values['authorization_phrase'] !== 'Allow connector-write bypass') {
      return 'Slack writes require the exact user-typed `Allow connector-write bypass` phrase.'
    }
    if (!nonemptyText(values['text'])) {
      return 'text must contain a message.'
    }
    if (
      values['confirm_token'] !== undefined &&
      typeof values['confirm_token'] !== 'string'
    ) {
      return 'confirm_token must be the preview token string.'
    }
  }
  if (name === 'resolve_users') {
    return usersProblem(values)
  }
  if (name === 'search_messages') {
    return nonemptyText(values['query'])
      ? countProblem(values, 'count', 100)
      : 'query must contain search text.'
  }
  const location =
    name === 'read_thread' || name === 'reply_to_thread'
      ? referenceProblem(values)
      : channelProblem(values)
  if (location) {
    return location
  }
  if (name === 'read_channel') {
    return countProblem(values, 'limit', 1000)
  }
  if (name === 'read_thread' || name === 'post_message') {
    return undefined
  }
  return undefined
}
