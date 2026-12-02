var assert = require('assert')

var a = require('../../../../packages/pasta/packages/harmony-reflect/index.js')
assert(new Proxy({}, {}).toString() === '[object Object]')
var b = require('../../../../packages/pasta/packages/harmony-reflect/index.js')
assert(a !== b)
assert(new Proxy({}, {}).toString() === '[object Object]') // fails
console.log('ok')
