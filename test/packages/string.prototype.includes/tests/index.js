'use strict'

var includes = require('../../../../packages/pasta/packages/string.prototype.includes/index.js')
var test = require('tape')

var runTests = require('./tests')

test('as a function', function (t) {
  runTests(includes, t)

  t.end()
})
