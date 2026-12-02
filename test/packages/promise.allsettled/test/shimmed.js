'use strict'

require('../../../../packages/pasta/packages/promise.allsettled/auto.js')

var test = require('tape')

var runTests = require('./builtin')

test('shimmed', function (t) {
  runTests(t)

  t.end()
})
