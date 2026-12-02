'use strict'

var values = require('../../../../packages/pasta/packages/array.of/index.js')
var test = require('tape')
var runTests = require('./tests')

test('as a function', function (t) {
  runTests(values, t)

  t.end()
})
