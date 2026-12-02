'use strict'

var test = require('tape')

var index = require('../../../../../packages/pasta/packages/date/Date/index.js')
var runTests = require('./tests')

test('entry point', function (t) {
  runTests(index, t)

  t.end()
})
