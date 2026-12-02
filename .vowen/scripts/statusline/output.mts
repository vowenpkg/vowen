export function writeStatusline(line: string): void {
  process.stdout.write(
    `${process.argv.includes('--json') ? JSON.stringify({ line }) : line}\n`,
  )
}
