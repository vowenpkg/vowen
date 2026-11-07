'use strict';

if (process.env.PRELOAD_GET_ITERATOR) {
	// eslint-disable-next-line global-require
	require('../../../../catalog/packages/es-get-iterator/index.js');
}

require('es5-shim');
require('es6-shim');

require('./');
