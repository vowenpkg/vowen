import {expectType} from 'tsd';
import isUnicodeSupported from '../../../catalog/packages/is-unicode-supported/index.js';

expectType<boolean>(isUnicodeSupported());
