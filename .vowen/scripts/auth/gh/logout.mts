import { main as runGhAuth } from '../../gh/auth.mts'

export async function logoutOfGitHub(): Promise<number> {
  return await runGhAuth(['logout'])
}
