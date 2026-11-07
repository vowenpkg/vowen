'use strict';

var implementation = require('../../../../catalog/packages/globalthis/implementation.js');
var test = require('tape');
var runTests = require('./tests');

test('implementation', function (t) {
	runTests(implementation, t);

	t.end();
});
