'use strict';

var codePointAt = require('../../../../catalog/packages/string.prototype.codepointat/index.js');
var test = require('tape');

var runTests = require('./tests');

test('as a function', function (t) {
	runTests(codePointAt, t);

	t.end();
});
