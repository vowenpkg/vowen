'use strict'

/*
 * Type-only assertions for hasOwn's d.ts. The body never runs - tsc fails
 * the build if the overload behavior regresses.
 */

var test = require('tape')

var hasOwn = require('../../../../packages/pasta/packages/hasown/index.js')

test('types', { skip: true }, function () {
  /*
   * 1. Narrows the object's type to add the checked key.
   * Without the object-narrowing overload, `value.foo` would error: `value`
   * would stay `unknown` (or, with only the key-narrowing overload, `'foo'`
   * would narrow to `never` since `keyof unknown` is `never`).
   */
  /**
   * @type {unknown}
   */
  var value = {}
  if (hasOwn(value, 'foo')) {
    /**
     * @type {unknown}
     */
    var x = value.foo
    void x
  }

  /*
   * 2. Narrows out `undefined` from the object's type as a side effect of
   * adding the key.
   */
  /**
   * @type {{ '[[Value]]'?: number } | undefined}
   */
  // eslint-disable-next-line no-unassigned-vars
  var desc
  if (hasOwn(desc, '[[Value]]')) {
    /*
     * desc is no longer possibly-undefined here; without object-narrowing
     * this would error "Object is possibly 'undefined'".
     */
    /**
     * @type {unknown}
     */
    var n = desc['[[Value]]']
    void n
  }
})
