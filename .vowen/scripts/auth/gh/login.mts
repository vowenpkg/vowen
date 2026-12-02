import { main as runGhAuth } from '../../gh/auth.mts'

export async function loginToGitHub(): Promise<number> {
  return await runGhAuth(['login'])
}
