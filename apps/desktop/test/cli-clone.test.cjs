'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const path=require('node:path'), fs=require('node:fs'), os=require('node:os');
const {spawnSync}=require('node:child_process');
test('Windows launcher uses system Node in a clone without the packaged executable',{skip:process.platform!=='win32'},t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'damar clone '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file='RUN_DAMAR_CLI.ps1';
  fs.copyFileSync(path.join(__dirname,'..',file), path.join(root,file));
  fs.mkdirSync(path.join(root,'src/cli'),{recursive:true});
  fs.writeFileSync(path.join(root,'src/cli/w5-main.cjs'),"console.log(JSON.stringify(process.argv.slice(2)))");
  const profile=path.join(root,'test profile');
  const r=spawnSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(root,file),'sessions','-UiProfile',profile],
    {windowsHide:true,encoding:'utf8',timeout:15000});
  assert.equal(r.status,0,r.stderr);
  assert.deepEqual(JSON.parse(r.stdout),['--profile',profile,'sessions']);
});
