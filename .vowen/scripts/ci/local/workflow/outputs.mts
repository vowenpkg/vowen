export function resolveLocalCiJobOutputs(
  definitions: Readonly<Record<string, string>>,
  stepOutputs: Readonly<Record<string, string>> | undefined,
  expandExpression: (expression: string) => string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(definitions).map(([name, template]) => [
      name,
      template.replace(
        /\$\{\{([\s\S]*?)\}\}/g,
        (expression: string, body: string) => {
          const step = /^\s*steps\.[^.]+\.outputs\.([^\s}]+)\s*$/.exec(body)
          return step
            ? (stepOutputs?.[step[1]!] ?? '')
            : expandExpression(expression)
        },
      ),
    ]),
  )
}
