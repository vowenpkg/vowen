import { runSetup } from '../../../../src/vowen/wizard/app.mts'
const states = process.argv.includes('--states')
console.log(
  'RESULT:' +
    JSON.stringify(
      await runSetup(
        states ? ['settings/editorconfig'] : [],
        states
          ? {
              4: 'C++ settings conflict with a local edit. Review before replacing.',
            }
          : {},
      ),
    ),
)
