'use strict'

var implementation = require('../../../../packages/pasta/packages/typedarray.prototype.slice/implementation.js')
var callBind = require('call-bind')
var test = require('tape')
var hasStrictMode = require('has-strict-mode')()
var runTests = require('./tests')

test('as a function', function (t) {
  t.test('bad array/this value', { skip: !hasStrictMode }, function (st) {
    /* eslint no-useless-call: 0 */
    st['throws'](
      function () {
        implementation.call(undefined)
      },
      TypeError,
      'undefined is not an object',
    )
    st['throws'](
      function () {
        implementation.call(null)
      },
      TypeError,
      'null is not an object',
    )

    st.end()
  })

  t.test(
    'Typed Array support',
    { skip: typeof Uint8Array === 'undefined' },
    function (st) {
      runTests(callBind(implementation), st)

      st.end()
    },
  )

  t.end()
})
