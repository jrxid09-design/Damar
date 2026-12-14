const test = require('node:test');
const assert = require('node:assert/strict');
const { def, state } = require('../src/control/views/cyber.js');
test('cached Cyber data distinguishes route loss, timeout and dead Core and recovers', async () => {
  let lifecycle = { ok:true }, result = { ok:false, error:'CYBER_DATA_UNAVAILABLE' };
  const h = { state:()=>({core:{lifecycle}}), get:async url=>url.endsWith('/cyber') ? result : {ok:false},
    refresh(){}, pageHeader:()=>'', panel:(name,body)=>body, statusBadgeHtml:(_,v)=>v,
    kvList:()=>'', kv:()=>'', escapeHtml:String, table:()=>'', cardTable:()=>'', btn:()=>'' };
  Object.assign(state,{lang:'id',data:{},lastSuccess:Date.now()});
  async function poll(){state.lastLoad=0;def.render(h);await new Promise(setImmediate);return def.render(h);}
  assert.match(await poll(), /kedaluwarsa.*CYBER_DATA_UNAVAILABLE/i);
  result.error='CORE_TIMEOUT';
  assert.match(await poll(), /kedaluwarsa.*CORE_TIMEOUT/i);
  lifecycle={ok:false,error:'CORE_UNREACHABLE'};
  assert.match(def.render(h), /kedaluwarsa.*CORE_UNREACHABLE/i);
  lifecycle={ok:true};result={ok:true,data:{dcd:{available:true}}};
  assert.doesNotMatch(await poll(),/kedaluwarsa/i);
});
