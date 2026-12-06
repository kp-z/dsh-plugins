import assert from 'node:assert/strict'
import test from 'node:test'
import { explicitDirectiveOf } from '../lib/adapters/slowvale/directive.js'

const places = [
  { id: 'place:office.tech_company_1', label: '科技公司 · 办公室' },
  { id: 'place:downtown.city_gym', label: '健身房' },
  { id: 'place:residential.apartment_1', label: '公寓' },
];

test('R598：问句/要信息的句子不算命令（现场：「马上给我看下 qviz_service 的目录地址」）', () => {
  assert.equal(explicitDirectiveOf('马上给我看下 qviz_service 的目录地址', places), null);
  assert.equal(explicitDirectiveOf('马上告诉我公司在哪', places), null);
  assert.equal(explicitDirectiveOf('你现在马上去哪？', places), null);
});

test('R598：真正的位移命令仍然生效', () => {
  assert.equal(explicitDirectiveOf('现在马上去公司', places)?.placeId, 'place:office.tech_company_1');
  assert.equal(explicitDirectiveOf('立刻去健身房', places)?.placeId, 'place:downtown.city_gym');
  assert.equal(explicitDirectiveOf('回公寓一趟', places)?.placeId, 'place:residential.apartment_1');
});

test('R598：光有立刻词没有位移动词，不算命令', () => {
  assert.equal(explicitDirectiveOf('马上处理一下这个 bug', places), null);
});