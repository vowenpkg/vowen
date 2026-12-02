import assert from 'node:assert/strict'
import test from 'node:test'
import { validationMessage } from '../../src/vowen/config.mts'

test('validation messages normalize array, string, legacy and root error paths', () => {
  assert.equal(
    validationMessage([
      { path: ['project', 'name'], message: 'array path' },
      { path: [], message: 'empty array path' },
      { path: 'direct.path', message: 'string path' },
      { instancePath: '/legacy/path', message: 'instance path' },
      { message: 'root path' },
    ]),
    'project.name: array path\n(root): empty array path\ndirect.path: string path\n/legacy/path: instance path\n(root): root path',
  )
})
