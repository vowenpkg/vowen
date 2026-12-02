'use strict'

var callBind = require('call-bind')
var test = require('tape')

var implementation = require('../../../../packages/pasta/packages/object.groupby/implementation.js')
var runTests = require('./tests')

test('as a function', function (t) {
  runTests(callBind(implementation, Object), t)

  t.end()
})
