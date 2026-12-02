'use strict'

var repeat = require('../../../../packages/pasta/packages/string.prototype.repeat/index.js')
var test = require('tape')

var runTests = require('./tests')

test('as a function', function (t) {
  runTests(repeat, t)

  t.end()
})
