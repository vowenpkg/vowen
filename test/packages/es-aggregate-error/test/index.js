'use strict'

var implementation = require('../../../../packages/pasta/packages/es-aggregate-error/index.js')
var test = require('tape')
var runTests = require('./tests')

test('as a constructor', function (t) {
  runTests(implementation, t)

  t.end()
})
