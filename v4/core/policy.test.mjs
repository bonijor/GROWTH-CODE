import {test} from "node:test";
import assert from "node:assert/strict";
import {can, roles} from "./policy.mjs";
const actor={id:"a",tenantId:"t",role:"advisor",active:true};
const own={tenantId:"t",ownerId:"a"};
test("advisor owns record",()=>assert.equal(can(actor,"write",own),true));
test("cross tenant denied even for admin",()=>assert.equal(can({...actor,role:"admin"},"read",{...own,tenantId:"other"}),false));
test("other advisor denied",()=>assert.equal(can(actor,"read",{...own,ownerId:"b"}),false));
test("inactive denied",()=>assert.equal(can({...actor,active:false},"read",own),false));
test("unknown role denied",()=>assert.equal(can({...actor,role:"constructor"},"read",own),false));
test("missing identity denied for every role",()=>{for(const role of Object.keys(roles)) assert.equal(can({...actor,role,id:undefined},"read",own),false)});
test("administrative read only",()=>assert.equal(can({...actor,role:"administrative"},"write",own),false));
test("all roles reject unknown actions",()=>{for(const role of Object.keys(roles)) assert.equal(can({...actor,role},"delete",own),false)});
test("supervisor reads and writes unowned records",()=>{for(const action of ["read","write"]) assert.equal(can({...actor,role:"supervisor"},action,{...own,ownerId:"b"}),true)});
test("only admin manages",()=>{for(const role of Object.keys(roles)) assert.equal(can({...actor,role},"manage",own),role==="admin")});
test("invalid identifiers rejected",()=>{for(const id of [null,123,{}," "]) assert.equal(can({...actor,id},"read",own),false)});
test("permission lists immutable",()=>assert.throws(()=>roles.advisor.push("manage"),TypeError));

test('role matrix applies to owned and other records within one tenant', () => {
  for (const [role, allowed] of Object.entries({
    admin: ['read','write','manage'], supervisor: ['read','write'],
    advisor: ['read','write'], administrative: ['read']
  })) {
    for (const ownerId of ['a','b']) {
      for (const action of ['read','write','manage','delete']) {
        const expected = allowed.includes(action) && (role !== 'advisor' || ownerId === 'a');
        const principal = { ...actor, role };
        const record = { ...own, ownerId };
        assert.equal(can(principal, action, record), expected);
        assert.equal(can(principal, action, { ...record, tenantId: 'other' }), false);
        assert.equal(can({ ...principal, active: false }, action, record), false);
      }
    }
  }
});
test('role and identifiers must be canonical strings', () => {
  for (const role of ['__proto__', 'toString', ['admin'], null, 'admin ']) {
    assert.equal(can({ ...actor, role }, 'read', own), false);
  }
  assert.equal(can({ ...actor, id: ' a' }, 'read', { ...own, ownerId: ' a' }), false);
  assert.equal(can({ ...actor, tenantId: 't ' }, 'read', { ...own, tenantId: 't ' }), false);
});
