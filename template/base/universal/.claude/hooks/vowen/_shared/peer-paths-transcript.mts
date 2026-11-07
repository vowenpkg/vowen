/*
 * @file Transcript tool-call path attribution shared by peer-path guards.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  extractApplyPatchTargets,
  extractApplyPatchWrappers,
} from './apply-patch.mts'
import {
  addTouchedFromBash,
  touchedFromBashDetailed,
} from './peer-paths-shell.mts'
import { readLedgerPathsDetailed } from './peer-paths-ledger.mts'
import { commandsFor } from './shell-command.mts'

/**
 * The tool-call parts carried by one transcript JSONL line, or `undefined` when
 * the line is blank, unparseable, or carries no tool call. Claude stores calls
 * in `message.content`; Codex stores `functions.apply_patch` inside a
 * `response_item` custom-tool input string. Every failure is a skip: the
 * transcript is advisory evidence, never a gate.
 */
function transcriptLineToolParts(line: string): unknown[] | undefined {
  if (!line.trim()) {
    return undefined
  }
  let entry: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(line)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return undefined
    }
    entry = parsed as Record<string, unknown>
  } catch {
    return undefined
  }
  const parts: unknown[] = []
  const msg = entry['message']
  const content = (msg as { content?: unknown | undefined } | undefined)
    ?.content
  if (Array.isArray(content)) {
    parts.push(...content)
  }
  const codexPart = codexTranscriptToolPart(entry['payload'])
  if (codexPart) {
    parts.push(codexPart)
  }
  return parts.length > 0 ? parts : undefined
}

function codexTranscriptToolPart(payload: unknown): unknown | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return undefined
  }
  const record = payload as Record<string, unknown>
  const type = record['type']
  const input = record['input'] ?? record['arguments']
  if (
    (type !== 'custom_tool_call' && type !== 'function_call') ||
    typeof input !== 'string'
  ) {
    return undefined
  }
  const name = record['name']
  return {
    name: typeof name === 'string' ? name : 'exec',
    input: { command: input },
  }
}

function transcriptLineCwd(line: string): string | undefined {
  if (!line.trim()) {
    return undefined
  }
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return undefined
  }
  if ((entry as { type?: unknown | undefined }).type !== 'session_meta') {
    return undefined
  }
  const payload = (entry as { payload?: unknown | undefined }).payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return undefined
  }
  const cwd = (payload as { cwd?: unknown | undefined }).cwd
  return typeof cwd === 'string' && cwd ? cwd : undefined
}

function transcriptCwd(raw: string): string | undefined {
  const lines = raw.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const cwd = transcriptLineCwd(lines[i]!)
    if (cwd) {
      return cwd
    }
  }
  return undefined
}

/**
 * The tool name and input of one transcript content part, or `undefined` when
 * the part is not a well-formed tool call.
 */
function toolCallFromPart(part: unknown):
  | {
      name: string
      input: {
        command?: unknown | undefined
        content?: unknown | undefined
        file_path?: unknown | undefined
        input?: unknown | undefined
        patch?: unknown | undefined
        text?: unknown | undefined
      }
    }
  | undefined {
  if (!part || typeof part !== 'object') {
    return undefined
  }
  const name = (part as { name?: unknown | undefined }).name
  const rawInput = (part as { input?: unknown | undefined }).input
  if (typeof name !== 'string') {
    return undefined
  }
  if (typeof rawInput === 'string') {
    return { name, input: { command: rawInput } }
  }
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return undefined
  }
  return {
    name,
    input: rawInput as {
      command?: unknown | undefined
      content?: unknown | undefined
      file_path?: unknown | undefined
      input?: unknown | undefined
      patch?: unknown | undefined
      text?: unknown | undefined
    },
  }
}

function addPatchTargets(
  patchText: string,
  touched: Set<string>,
  cwd: string | undefined,
): void {
  for (const target of extractApplyPatchTargets(patchText, cwd ?? '')) {
    touched.add(target)
  }
}

function directApplyPatchText(
  name: string,
  input: {
    command?: unknown | undefined
    content?: unknown | undefined
    input?: unknown | undefined
    patch?: unknown | undefined
    text?: unknown | undefined
  },
): string | undefined {
  if (name !== 'apply_patch' && name !== 'functions.apply_patch') {
    return undefined
  }
  return [input.command, input.content, input.input, input.patch, input.text]
    .filter((value): value is string => typeof value === 'string')
    .join('\n')
}

function addApplyPatchTargets(
  name: string,
  input: {
    command?: unknown | undefined
    content?: unknown | undefined
    input?: unknown | undefined
    patch?: unknown | undefined
    text?: unknown | undefined
  },
  touched: Set<string>,
  cwd: string | undefined,
): void {
  const command = typeof input.command === 'string' ? input.command : undefined
  const direct = directApplyPatchText(name, input)
  if (direct) {
    addPatchTargets(direct, touched, cwd)
  }
  if (name === 'exec' && command) {
    for (const patch of extractApplyPatchWrappers(command)) {
      addPatchTargets(patch, touched, cwd)
    }
  }
  if (
    name === 'Bash' &&
    command &&
    commandsFor(command, 'apply_patch').length
  ) {
    addPatchTargets(command, touched, cwd)
  }
}

/**
 * Whether a tool name is one whose `file_path` proves the session WROTE that
 * file. `git add` is deliberately absent: staging is not authorship.
 */
function isFileWritingToolName(name: string): boolean {
  return name === 'Edit' || name === 'NotebookEdit' || name === 'Write'
}

/**
 * Record one transcript tool call's paths into the union set: a write target's
 * `file_path`, or the `git add|mv|rm` arguments of a Bash command.
 */
function addTouchedFromToolPart(
  part: unknown,
  touched: Set<string>,
  cwd: string | undefined,
): void {
  const call = toolCallFromPart(part)
  if (!call) {
    return
  }
  const filePath = call.input.file_path
  if (
    typeof filePath === 'string' &&
    filePath &&
    isFileWritingToolName(call.name)
  ) {
    touched.add(path.resolve(cwd ?? '', filePath))
  }
  addApplyPatchTargets(call.name, call.input, touched, cwd)
  const command = call.input.command
  if (call.name === 'Bash' && typeof command === 'string') {
    addTouchedFromBash(command, touched)
  }
}

/**
 * The set of absolute paths THIS session modified, read from the transcript
 * JSONL: Edit / Write `file_path` plus `git add|mv|rm <path>` Bash arguments.
 * Returns an empty set on missing / unreadable transcript.
 */
export function readTouchedPaths(
  transcriptPath: string | undefined,
): Set<string> {
  const touched = new Set<string>()
  if (!transcriptPath) {
    return touched
  }
  let raw: string
  try {
    raw = readFileSync(transcriptPath, 'utf8')
  } catch {
    return touched
  }
  const cwd = transcriptCwd(raw)
  const lineItems = raw.split(/\r?\n/)
  for (let j = 0, { length: jlen } = lineItems; j < jlen; j += 1) {
    const parts = transcriptLineToolParts(lineItems[j]!)
    if (!parts) {
      continue
    }
    for (let i = 0, { length } = parts; i < length; i += 1) {
      addTouchedFromToolPart(parts[i], touched, cwd)
    }
  }
  return touched
}

export interface SessionTouched {
  // Paths the session provably wrote: Edit/Write/NotebookEdit targets and
  // git mv/rm targets, from the transcript plus the same-turn ledger.
  readonly authored: Set<string>
  // Paths the session only ever `git add`ed — staged, never written. A
  // lander must NOT commit these as this session's work: a surgical add
  // of a peer's file would land their half-done content under this
  // session's signature.
  readonly stagedOnly: Set<string>
}

/**
 * Record one transcript tool call into the split sets: a write target counts as
 * authored, a Bash command contributes both halves of its verb split.
 */
function addSplitPathsFromToolPart(
  part: unknown,
  authored: Set<string>,
  staged: Set<string>,
  cwd: string | undefined,
): void {
  const call = toolCallFromPart(part)
  if (!call) {
    return
  }
  const filePath = call.input.file_path
  if (
    typeof filePath === 'string' &&
    filePath &&
    isFileWritingToolName(call.name)
  ) {
    authored.add(path.resolve(cwd ?? '', filePath))
  }
  addApplyPatchTargets(call.name, call.input, authored, cwd)
  const command = call.input.command
  if (call.name === 'Bash' && typeof command === 'string') {
    const detailed = touchedFromBashDetailed(command)
    for (const p of detailed.authored) {
      authored.add(p)
    }
    for (const p of detailed.staged) {
      staged.add(p)
    }
  }
}

/**
 * Walk the transcript JSONL and fill the split sets. A missing or unreadable
 * transcript adds nothing: the caller still has the same-turn ledger.
 */
function addTranscriptSplitPaths(
  transcriptPath: string | undefined,
  authored: Set<string>,
  staged: Set<string>,
): void {
  if (!transcriptPath) {
    return
  }
  let raw: string
  try {
    raw = readFileSync(transcriptPath, 'utf8')
  } catch {
    return
  }
  const cwd = transcriptCwd(raw)
  const lineItems = raw.split(/\r?\n/)
  for (let j = 0, { length: jlen } = lineItems; j < jlen; j += 1) {
    const parts = transcriptLineToolParts(lineItems[j]!)
    if (!parts) {
      continue
    }
    for (let i = 0, { length } = parts; i < length; i += 1) {
      addSplitPathsFromToolPart(parts[i], authored, staged, cwd)
    }
  }
}

/**
 * The session's touched paths, split by what the evidence proves. The
 * plain `readSessionTouchedPaths`, the union, remains for consumers where
 * staging IS the right signal, the staging guard passing your own adds.
 */
export function readSessionTouchedPathsDetailed(
  transcriptPath: string | undefined,
): SessionTouched {
  const authored = new Set<string>()
  const staged = new Set<string>()
  // Transcript pass — same walk as readTouchedPaths, verb-aware.
  addTranscriptSplitPaths(transcriptPath, authored, staged)
  // Same-turn ledger pass — provenance-tagged lines split the same way.
  const ledger = readLedgerPathsDetailed(transcriptPath)
  for (const p of ledger.authored) {
    authored.add(p)
  }
  for (const p of ledger.staged) {
    staged.add(p)
  }
  const stagedOnly = new Set<string>()
  for (const p of staged) {
    if (!authored.has(p)) {
      stagedOnly.add(p)
    }
  }
  return { authored, stagedOnly }
}
