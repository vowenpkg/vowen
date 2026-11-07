'use strict';

var test = require('tape');

var implementation = require('../../../../../catalog/packages/date/Date/implementation.js');
var runTests = require('./tests');

test('implementation', function (t) {
	runTests(implementation, t);

	t.end();
});
