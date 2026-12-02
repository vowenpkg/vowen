'use strict'

var endsWith = require('../../../../packages/pasta/packages/string.prototype.endswith/index.js')
var test = require('tape')

var runTests = require('./tests')

test('as a function', function (t) {
  runTests(endsWith, t)

  t.end()
})
