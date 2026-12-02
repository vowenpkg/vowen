import {expectType} from 'tsd';
import isInteractive from '../../../catalog/packages/is-interactive/index.js';

expectType<boolean>(isInteractive({
	stream: process.stderr
}));
