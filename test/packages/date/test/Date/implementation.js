'use strict'

var test = require('tape')

var implementation = require('../../../../../packages/pasta/packages/date/Date/implementation.js')
var runTests = require('./tests')

test('implementation', function (t) {
  runTests(implementation, t)

  t.end()
})
