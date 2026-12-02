'use strict'

var implementation = require('../../../../packages/pasta/packages/string.fromcodepoint/implementation.js')
var test = require('tape')

var runTests = require('./tests')

test('implementation', function (t) {
  runTests(implementation, t)

  t.end()
})
