'use strict'

var implementation = require('../../../../packages/pasta/packages/es-aggregate-error/implementation.js')
var test = require('tape')
var runTests = require('./tests')

test('as a function', function (t) {
  runTests(implementation, t)

  t.end()
})
