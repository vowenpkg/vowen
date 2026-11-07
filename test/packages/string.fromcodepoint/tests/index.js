'use strict';

var index = require('../../../../catalog/packages/string.fromcodepoint/index.js');
var test = require('tape');

var runTests = require('./tests');

test('as a function', function (t) {
	runTests(index, t);

	t.end();
});
