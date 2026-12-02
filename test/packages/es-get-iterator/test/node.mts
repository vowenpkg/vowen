import getIterator from '../../../../packages/pasta/packages/es-get-iterator/node.mts'
import Module from 'module'

const require = Module.createRequire(import.meta.url)
const id =
  require.resolve('../../../../packages/pasta/packages/es-get-iterator/node.js')
const mod = new Module(id)
mod.exports = getIterator
require.cache[id] = mod

require('./')
