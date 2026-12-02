'use strict'

var index = require('../../../../packages/pasta/packages/string.fromcodepoint/index.js')
var test = require('tape')

var runTests = require('./tests')

test('as a function', function (t) {
  runTests(index, t)

  t.end()
})
