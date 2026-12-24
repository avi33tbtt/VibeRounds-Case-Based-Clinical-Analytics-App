'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the page loads the section fold script, which stores and sends nothing', () => {
  assert.match(read('index.html'), /<script id="section-fold" src="\/section-fold\.js"><\/script>/);
  assert.doesNotMatch(read('section-fold.js'), /localStorage|sessionStorage|innerHTML|fetch\(|eval\(/);
});
