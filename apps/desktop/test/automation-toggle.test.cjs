'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCoreSettings}=require('../src/core-host/core-settings.cjs');
const {createCyberBinding}=require('../src/core-host/cyber.cjs');
test('automation toggles persist and validate',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'damar-auto-')); const file=path.join(dir,'settings.json');
 const s=createCoreSettings({file,isProtected:()=>false});
 assert.deepEqual(s.automation(),{councilAuto:true,werkudaraPatrol:true});
 s.update({automation:{councilAuto:false}});
 assert.deepEqual(createCoreSettings({file,isProtected:()=>false}).automation(),{councilAuto:false,werkudaraPatrol:true});
 assert.throws(()=>s.update({automation:{councilAuto:'off'}}),/AUTOMATION_SETTINGS_INVALID/);
});
test('patrol toggle reaches daemon endpoint',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'damar-cyber-')); fs.writeFileSync(path.join(dir,'.env'),'DAMAR_TOKEN=test-token\nPORT=3000\n');
 const calls=[];
 const fetchImpl=async(url,opts)=>{calls.push([url,opts]); if(url.endsWith('/')) return {ok:true,json:async()=>({success:true,message:'Welcome to Damar',data:{status:'online'}})}; return {ok:true,json:async()=>({data:{patrolLoop:{mode:'nonaktif'}}})};};
 const b=createCyberBinding({installRoot:dir,fetchImpl});
 const r=await b.setPatrolEnabled(false);
 assert.equal(r.ok,true); assert.equal(calls[1][0],'http://127.0.0.1:3000/api/ui/cyber/patrol'); assert.equal(JSON.parse(calls[1][1].body).enabled,false);
});
test('presence and control expose both toggles',()=>{
 const root=path.join(__dirname,'..');
 const presence=fs.readFileSync(path.join(root,'src/presence/renderer/idle_present.html'),'utf8');
 const control=fs.readFileSync(path.join(root,'src/control/control.js'),'utf8');
 for(const s of ['Diskusi Pandawa Council','Patroli Werkudara Cybersec','automation-set']) assert.ok(presence.includes(s),s);
 for(const s of ['Diskusi Pandawa Council otomatis','Patroli Werkudara Cybersec otomatis','data-save-automation']) assert.ok(control.includes(s),s);
});
