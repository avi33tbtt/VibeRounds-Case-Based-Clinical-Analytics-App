'use strict';
const test = require('node:test');
const dq = require('../data-quality.js');
test('data-quality part 1 self-test (structural validation)', () => dq.selftest());
