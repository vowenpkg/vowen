import fs from 'node:fs/promises'

export interface WorktreeSweepTask {
  targetRef: string
  candidatePath: string
}

export async function readWorktreeSweepQueue(config: {
  cursorPath: string
  paths: string[]
  targets: string[]
}): Promise<WorktreeSweepTask[]> {
  const tasks = config.targets.flatMap(targetRef =>
    config.paths.map(candidatePath => ({
      __proto__: null,
      targetRef,
      candidatePath,
    })),
  )
  let previous: string
  try {
    previous = await fs.readFile(config.cursorPath, 'utf8')
  } catch {
    return tasks
  }
  const position = tasks.findIndex(task => JSON.stringify(task) === previous)
  if (position < 0) {
    return tasks
  }
  return [...tasks.slice(position + 1), ...tasks.slice(0, position + 1)]
}

export async function writeWorktreeSweepCursor(
  cursorPath: string,
  task: WorktreeSweepTask,
): Promise<void> {
  await fs.writeFile(cursorPath, JSON.stringify(task))
}
