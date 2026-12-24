'use strict';
// Copy and CSV download on the Output tab: the text they produce.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = index.match(/<script id="ui-export">([\s\S]*?)<\/script>/)[1];
const sb = { window: {}, document: { addEventListener() {} } };
vm.createContext(sb); vm.runInContext(code, sb);
const { toCsv, toTsv } = sb.window.outputExport;
const table = { kind: 'table', title: 'T', cols: ['Code', 'Name', 'Value'], rows: [['X1', 'a, "b"', -2], ['X2', '=1+1', null]] };

test('CSV quotes commas and quotes, keeps numbers and stops formulas', () => {
  assert.strictEqual(toCsv([table]), 'Code,Name,Value\r\nX1,"a, ""b""",-2\r\nX2,\'=1+1,');
});

test('copy text is tab separated; several sections carry their titles; series points become rows', () => {
  const series = { kind: 'series', title: 'S', xLabel: 'Day', yLabel: 'Value', series: [{ name: 'HbA1c', points: [{ x: '2026-01-01', y: 7 }] }] };
  assert.strictEqual(toTsv([series]), 'Series\tDay\tValue\nHbA1c\t2026-01-01\t7');
  assert.match(toTsv([table, series]), /^T\nCode\tName\tValue[\s\S]*\n\nS\nSeries/);
});
