'use strict'

require('../../../../packages/pasta/packages/es-aggregate-error/auto.js')

var test = require('tape')

var runTests = require('./builtin')

test('shimmed', function (t) {
  runTests(t)

  t.end()
})
