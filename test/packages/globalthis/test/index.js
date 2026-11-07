'use strict';

var systemGlobal = require('../../../../catalog/packages/globalthis/index.js');
var test = require('tape');
var runTests = require('./tests');

test('as a function', function (t) {
	runTests(systemGlobal(), t);

	t.end();
});
