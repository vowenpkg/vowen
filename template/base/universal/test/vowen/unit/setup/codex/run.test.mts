import { describe, expect, it } from 'vitest'

import { renderCodexHooksConfig } from '../../../../../../../../.vowen/scripts/setup/codex/run.mts'

describe('renderCodexHooksConfig', () => {
  it('uses the setup runtime JSON formatting contract', () => {
    const output = renderCodexHooksConfig({
      spec: {
        command: 'node .vowen/scripts/cross-cli/run.mts',
        events: new Map([['SessionStart', {}]]),
        generatedDescription: 'Generated hooks',
        timeoutSeconds: 10,
      },
    })

    expect(output).toBe(
      '{\n' +
        '  "description": "Generated hooks",\n' +
        '  "hooks": {\n' +
        '    "SessionStart": [\n' +
        '      {\n' +
        '        "hooks": [\n' +
        '          {\n' +
        '            "command": "node .vowen/scripts/cross-cli/run.mts SessionStart",\n' +
        '            "timeout": 10,\n' +
        '            "type": "command"\n' +
        '          }\n' +
        '        ]\n' +
        '      }\n' +
        '    ]\n' +
        '  }\n' +
        '}\n',
    )
  })
})
