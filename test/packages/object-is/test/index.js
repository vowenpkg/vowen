'use strict'

var index = require('../../../../packages/pasta/packages/object-is/index.js')
var test = require('tape')

var runTests = require('./tests')

test('as a function', function (t) {
  runTests(index, t)

  t.end()
})
