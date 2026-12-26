import {test} from 'node:test';
import assert from 'node:assert/strict';
import {transition} from './crm.mjs';
import {evaluateAgentAction as evaluate} from './arm.mjs';
const a={id:'a',tenantId:'t',role:'advisor',active:true},d={id:'d',tenantId:'t',ownerId:'a',stage:'new'},g={tenantId:'t',active:true,mode:'auto',actions:['summarize','send_message','change_budget']};
test('transition immutable',()=>{const r=transition(a,d,'qualified');assert.equal(r.ok,true);assert.equal(r.event.from,'new');assert.equal(d.stage,'new')});
test('cross tenant denied',()=>assert.equal(transition(a,{...d,tenantId:'x'},'won').reason,'denied'));
test('loss reason required',()=>assert.equal(transition(a,d,'lost').reason,'reason_required'));
test('closed deal denied',()=>assert.equal(transition(a,{...d,stage:'won'},'new').reason,'closed'));
test('read allowed',()=>assert.equal(evaluate(a,g,d,'summarize'),'allowed'));
test('auto still needs approval',()=>assert.equal(evaluate(a,g,d,'change_budget'),'approval_required'));
test('read mode cannot send',()=>assert.equal(evaluate(a,{...g,mode:'read'},d,'send_message'),'denied'));
test('foreign agent denied',()=>assert.equal(evaluate(a,{...g,tenantId:'x'},d,'summarize'),'denied'));
test('unknown action denied',()=>assert.equal(evaluate(a,{...g,actions:['unknown']},d,'unknown'),'denied'));

test('an event needs an unambiguous deal id', () => {
  for (const id of [undefined, null, 0, {}, '', ' ', ' d']) {
    assert.deepEqual(transition(a, { ...d, id }, 'qualified'), { ok: false, reason: 'invalid_deal' });
  }
});
test('loss has a scoped, trimmed event and does not mutate the deal', () => {
  const result = transition(a, Object.freeze({ ...d }), 'lost', '  declined  ');
  assert.deepEqual(result.event, {
    tenantId: 't', actorId: 'a', dealId: 'd', from: 'new', to: 'lost', reason: 'declined'
  });
  assert.deepEqual(result.deal, { ...d, stage: 'lost' });
  for (const reason of [null, 1, {}, '  ']) {
    assert.equal(transition(a, d, 'lost', reason).reason, 'reason_required');
  }
});
test('invalid, duplicate and closed stages emit no event', () => {
  for (const [stage, next, reason] of [
    ['other', 'won', 'invalid_stage'], ['new','other','invalid_stage'],
    ['new','new','invalid_stage'], ['lost','qualified','closed'], ['won','lost','closed']
  ]) assert.deepEqual(transition(a, { ...d, stage }, next), { ok: false, reason });
});
test('CRM and ARM enforce ownership, tenant, active status and read-only role', () => {
  for (const actor of [{ ...a, id: 'b' }, { ...a, active: false },
    { ...a, role: 'administrative' }, { ...a, role: 'admin', tenantId: 'x' }]) {
    assert.deepEqual(transition(actor, d, 'won'), { ok: false, reason: 'denied' });
    assert.equal(evaluate(actor, g, d, 'send_message'), 'denied');
    assert.equal(evaluate(actor, g, d, 'summarize'), actor.role === 'administrative' ? 'allowed' : 'denied');
  }
});
test('ARM binds decisions to an identified record', () => {
  for (const id of [undefined, '', ' ', 1]) {
    assert.equal(evaluate(a, g, { ...d, id }, 'summarize'), 'denied');
    assert.equal(evaluate(a, g, { ...d, id }, 'send_message'), 'denied');
  }
});
test('ARM never executes sensitive actions automatically in any mode', () => {
  const actions = ['send_message', 'update_record', 'change_budget'];
  for (const mode of ['approval', 'auto', 'read', 'other']) {
    for (const action of actions) {
      const expected = ['approval', 'auto'].includes(mode) ? 'approval_required' : 'denied';
      assert.equal(evaluate(a, { ...g, mode, actions }, d, action), expected);
    }
  }
});
test('ARM allows only configured reads on active agents', () => {
  for (const action of ['summarize','classify','recommend']) {
    assert.equal(evaluate(a, { ...g, mode: 'read', actions: [action] }, d, action), 'allowed');
  }
  for (const agent of [null, { ...g, active: false }, { ...g, mode: 'other' },
    { ...g, actions: [] }, { ...g, actions: 'summarize' }]) {
    assert.equal(evaluate(a, agent, d, 'summarize'), 'denied');
  }
});
