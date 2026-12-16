'use strict';
const test = require('node:test');
const R = require('../case-quality-read.js');
test('case-quality-read self-test (SQL, ids as one parameter, grouping, limit)', () => R.selftest());
