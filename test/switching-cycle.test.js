const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('switching probe embeds each host cycle value in the browser expression', () => {
  const source = fs.readFileSync(path.join(__dirname, '../tools/verify-switching.cjs'), 'utf8');
  const template = source.match(/const before = await inSidebar\(`([^`]+)`\)/)[1];
  const build = new Function('cycle', 'stateExpression', 'return `' + template + '`;');
  const d = { documentElement: { dataset: {} }, scrollingElement: { scrollTop: 0 } };
  const state = '({token:d.documentElement.dataset.switchToken,scroll:d.scrollingElement.scrollTop})';
  const observed = vm.runInNewContext(build(3, state), { d });
  assert.equal(observed.token, 'usb-3');
  assert.equal(observed.scroll, 110);
});
