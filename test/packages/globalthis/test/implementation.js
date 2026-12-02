'use strict'

var implementation = require('../../../../packages/pasta/packages/globalthis/implementation.js')
var test = require('tape')
var runTests = require('./tests')

test('implementation', function (t) {
  runTests(implementation, t)

  t.end()
})
