'use strict'

var getPrototypeOf = require('../../../../packages/pasta/packages/reflect.getprototypeof/index.js')
var test = require('tape')
var runTests = require('./tests')

test('as a function', function (t) {
  runTests(getPrototypeOf, t)

  t.end()
})
