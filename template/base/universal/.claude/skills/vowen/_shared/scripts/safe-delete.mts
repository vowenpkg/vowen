import {
  strictDelete,
  strictDeleteSync,
} from '../../../../../scripts/vowen/fs/strict.mts'

export async function safeDelete(target: string, base: string): Promise<void> {
  await strictDelete(target, { base })
}

export function safeDeleteSync(target: string, base: string): void {
  strictDeleteSync(target, { base })
}
