'use strict';

var getPrototypeOf = require('../../../../catalog/packages/object.getprototypeof/implementation.js');
var test = require('tape');
var runTests = require('./tests');

test('as a function', function (t) {
	runTests(getPrototypeOf, t);

	t.end();
});
