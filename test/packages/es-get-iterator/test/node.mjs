import getIterator from '../../../../catalog/packages/es-get-iterator/node.mjs';
import Module from 'module';

const require = Module.createRequire(import.meta.url);
const id = require.resolve('../../../../catalog/packages/es-get-iterator/node.js');
const mod = new Module(id);
mod.exports = getIterator;
require.cache[id] = mod;

require('./');
