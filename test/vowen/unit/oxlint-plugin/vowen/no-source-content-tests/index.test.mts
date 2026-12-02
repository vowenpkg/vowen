import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-source-content-tests/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-source-content-tests', () => {
  it('flags assertions over source/markdown text in test files', () => {
    new RuleTester().run('no-source-content-tests', rule, {
      valid: [
        {
          code: "import { readFileSync } from 'node:fs'\nconst data = JSON.parse(readFileSync('data.json', 'utf8'))\nassert.equal(data.ok, true)\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { readFileSync } from 'node:fs'\nconst md = readFileSync('README.md', 'utf8')\n// oxlint-disable-next-line vowen/no-source-content-tests -- stable heading\nassert.match(md, /^# Title/)\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { readFileSync } from 'node:fs'\nconst md = readFileSync('README.md', 'utf8')\nassert.match(md, /some wording/)\n",
          filename: 'src/helper.mts',
        },
        {
          code: "import fs from 'node:fs'\nconst arr = [1, , 2]\nlet uninit\nconst selfRef = selfRef\nconst computed = fs['readFileSync']('README.md', 'utf8')\nconst cyc = fs.readFileSync(selfRef, 'utf8')\nassert.equal(computed, 'ok')\nassert.equal(cyc, 'ok')\nassert.equal(uninit, 'x')\nassert.equal(selfRef, 'x')\nassert.equal(globalVar, 'x')\nassert.ok(obj[m](uninit))\nexpect.toBe(1)\nexpect(uninit).foo().toBe(1)\n;(await fn()).toBe(1)\nexport { arr }\n",
          filename: 'sample.test.mts',
        },
      ],
      invalid: [
        {
          code: "import { readFileSync } from 'node:fs'\nconst md = readFileSync('README.md', 'utf8')\nassert.match(md, /some wording/)\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'sourceContentAssertion' }],
        },
        {
          code: "import { readFileSync } from 'node:fs'\nexpect(readFileSync('index.mts', 'utf8')).toContain('helper')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'sourceContentAssertion' }],
        },
        {
          code: "import fs from 'node:fs'\nconst target = 'README.md'\nconst md = fs.readFileSync(target, 'utf8')\nassert(md.includes('heading'))\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'sourceContentAssertion' }],
        },
        {
          code: "import { readFileSync } from 'node:fs'\nconst p = 'README.md'\nconst md = readFileSync(path.join(p, p), 'utf8')\nassert.ok(/heading/.test(md))\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'sourceContentAssertion' }],
        },
        {
          code: "import { readFileSync } from 'node:fs'\nconst md = readFileSync(new URL('README.md', import.meta.url), 'utf8')\nexpect(md.includes('heading')).toBe(true)\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'sourceContentAssertion' }],
        },
        {
          code: "import { readFileSync } from 'node:fs'\nconst target = 'README.md'\nconst md1 = readFileSync(dir + '/README.md', 'utf8')\nconst md2 = readFileSync(`a.md${sub}b.md`, 'utf8')\nconst md3 = readFileSync(`${target}`, 'utf8')\nassert.match('prefix: ' + md1, /heading/)\nassert.match(md2.toUpperCase(), /HEADING/)\nassert.match(md3, /heading/)\n",
          filename: 'sample.test.mts',
          errors: [
            { messageId: 'sourceContentAssertion' },
            { messageId: 'sourceContentAssertion' },
            { messageId: 'sourceContentAssertion' },
          ],
        },
        {
          code: "const doc = renderDocs()\nconst ch = doc[0]\nassert.equal(ch, '#')\nexpect(doc).not.toContain('foo')\n",
          filename: 'sample.test.mts',
          errors: [
            { messageId: 'sourceContentAssertion' },
            { messageId: 'sourceContentAssertion' },
          ],
        },
      ],
    })
  })
})
