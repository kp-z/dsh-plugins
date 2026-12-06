import assert from 'node:assert/strict'
import test from 'node:test'
import { explicitDirectiveOf } from '../lib/adapters/slowvale/directive.js'

const places = [
  { id: 'place:office.tech_company_1', label: '科技公司 · 办公室' },
  { id: 'place:downtown.city_gym', label: '健身房' },
  { id: 'place:residential.apartment_1', label: '公寓' },
];

test('R596：明确命令（现在马上去公司）能被认出并指出地点', () => {
  const d = explicitDirectiveOf('现在马上去公司', places);
  assert.ok(d !== null, '命令必须被识别');
  assert.equal(d.placeId, 'place:office.tech_company_1');
});

test('R596：没有立刻类词的普通要求不算命令（不能越权打断）', () => {
  assert.equal(explicitDirectiveOf('有空去趟公司看看', places), null);
  assert.equal(explicitDirectiveOf('你想去健身房吗', places), null);
});

test('R596：有立刻类词但没点地点，也不动（不猜去哪）', () => {
  assert.equal(explicitDirectiveOf('你马上过来', places), null);
});

test('R596：命令可以点名非办公室地点', () => {
  const d = explicitDirectiveOf('立刻去健身房', places);
  assert.ok(d !== null);
  assert.equal(d.placeId, 'place:downtown.city_gym');
});