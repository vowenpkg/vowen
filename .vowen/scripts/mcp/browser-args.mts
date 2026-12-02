export function assertNoBrowserMcpArgs(argv: readonly string[]): void {
  if (argv.length > 0) {
    throw new Error(
      `MCP browser argument refused.\n  Where: browser MCP wrapper.\n  Saw: ${argv[0]}; wanted the vowen-owned server configuration.\n  Fix: remove forwarded server arguments and run the package script without options.`,
    )
  }
}
