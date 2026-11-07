'use strict';

var implementation = require('../../../../catalog/packages/string.fromcodepoint/implementation.js');
var test = require('tape');

var runTests = require('./tests');

test('implementation', function (t) {
	runTests(implementation, t);

	t.end();
});
