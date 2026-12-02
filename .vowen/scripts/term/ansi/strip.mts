function ansiRegex(): RegExp {
  const terminator = '(?:\\u0007|\\u001B\\u005C|\\u009C)'
  const osc = `(?:\\u001B\\][\\s\\S]*?${terminator})`
  const csi =
    '[\\u001B\\u009B][[\\]()#;?]*(?:\\d{1,4}(?:[;:]\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]'
  return new RegExp(`${osc}|${csi}`, 'g')
}

const ANSI_FULL = ansiRegex()

export function stripAnsi(text: string): string {
  return text.replace(ANSI_FULL, '')
}
