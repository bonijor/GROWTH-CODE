import test from 'node:test';
import assert from 'node:assert/strict';
import { validApprovalParameters as valid } from './arm-payload.mjs';

test('send_message accepts bounded, nonempty exact text', () => {
  assert.equal(valid('send_message', {text:'Hola, ¿cómo estás?\nGrowth Code'}), true);
  assert.equal(valid('send_message', {text:'x'.repeat(2000)}), true);
});
test('send_message rejects extra fields and invalid values', () => {
  for (const payload of [null, [], {}, {text:' '}, {text:1}, {text:'x'.repeat(2001)},
    {text:'Hola', recipient:'external'}, {text:'a\u0000'}, {text:'\ud800'},
    JSON.parse('{"text":"Hola","__proto__":{}}')]) {
    assert.equal(valid('send_message',payload),false);
  }
});
test('update_record allows only a bounded title for the scoped deal', () => {
  assert.equal(valid('update_record',{title:'Nueva oportunidad'}),true);
  for (const p of [{title:''},{title:'x'.repeat(161)},{title:'Ok',ownerId:'other'},
    {stage:'won'},{title:'Ok',tenantId:'other'}]) assert.equal(valid('update_record',p),false);
});
test('change_budget uses explicit minor units and currency', () => {
  const base={campaignId:'synthetic_1',amountMinor:12500,currency:'ARS'};
  assert.equal(valid('change_budget',base),true);
  assert.equal(valid('change_budget',{...base,currency:'USD'}),true);
  for (const patch of [{amountMinor:0},{amountMinor:-1},{amountMinor:1.5},
    {amountMinor:'12500'},{amountMinor:Number.MAX_SAFE_INTEGER+1},{currency:'EUR'},{currency:'ars'},
    {campaignId:'../other'},{campaignId:''},{token:'secret'}]) {
    assert.equal(valid('change_budget',{...base,...patch}),false);
  }
});
test('read actions and unknown actions cannot create review payloads', () => {
  for (const action of ['summarize','classify','recommend','unknown','__proto__']) {
    assert.equal(valid(action,{text:'Hello'}),false);
  }
});
