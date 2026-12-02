'use strict'

var replaceAllShim = require('../../../../packages/pasta/packages/string.prototype.replaceall/index.js')
var test = require('tape')

var runTests = require('./tests')

test('as a function', function (t) {
  runTests(replaceAllShim, t)

  t.end()
})
