'use strict'

var numberIsNaN = require('../../../../packages/pasta/packages/is-nan/index.js')
var test = require('tape')
var runTests = require('./tests')

test('as a function', function (t) {
  runTests(numberIsNaN, t)

  t.end()
})
