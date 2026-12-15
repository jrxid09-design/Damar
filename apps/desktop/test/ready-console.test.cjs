'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const sleep = require('node:timers/promises').setTimeout;
const root = path.resolve(__dirname, '..');
test('READY admits the seven authenticated Control console reads', {
  skip: !fs.existsSync(path.join(root,'core-snapshot/SNAPSHOT_MANIFEST.json')) && 'build the desktop snapshot first',
  timeout: 90000
}, async t => {
  // The source-only CI snapshot resolves packages from the checkout's node_modules.
  const dir = fs.mkdtempSync(path.join(root,'core-snapshot','damar-console-'));
  const session = path.join(dir,'session');
  const socket = require('node:net').createServer();
  await new Promise(resolve => socket.listen(0,'127.0.0.1',resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const errFile = path.join(dir,'core-stderr.log');
  const errFd = fs.openSync(errFile,'w');
  const child = spawn(process.execPath,[path.join(root,'src/core-host/core-host.cjs'),session],{
    windowsHide:true, stdio:['ignore',errFd,errFd], env:{...process.env, NODE_ENV:'test', DAMAR_CORE_TEST_FIXTURES:'1',
      DAMAR_CYBER_DAEMON_URL:'http://127.0.0.1:1', LOCALAPPDATA:dir, APPDATA:dir,
      DAMAR_CORE_PORT:String(port), DAMAR_DATA_ROOT:dir, DAMAR_EGRESS:'loopback', DAMAR_CORE_HOST_CHILD:'0',
      DAMAR_CORE_SNAPSHOT:path.join(root,'core-snapshot')}});
  t.after(async () => {
    if(child.exitCode===null && !child.signalCode) child.kill();
    for(let i=0;i<100 && fs.existsSync(path.join(session,'core-host.json'));i++){
      try { process.kill(read('core-host').pid,0); } catch { break; }
      await sleep(100);
    }
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  });
  function read(name){return JSON.parse(fs.readFileSync(path.join(session,name+'.json'),'utf8'));}
  for(let i=0;i<600 && !fs.existsSync(path.join(session,'core-host.json'));i++){
    assert.equal(child.exitCode,null,'Core exited before READY: '+(fs.existsSync(errFile)?fs.readFileSync(errFile,'utf8').slice(-2000):''));await sleep(100);
  }
  const { address } = read('core-host');
  assert.equal(address,'http://127.0.0.1:'+port);
  fs.mkdirSync(path.join(dir,'state'),{recursive:true});
  fs.writeFileSync(path.join(dir,'state/last-core.json'),JSON.stringify({session}));
  const cli = require('node:child_process').spawnSync(process.execPath,
    [path.join(root,'src/cli/w5-main.cjs'),'--profile',path.join(dir,'profile'),'sessions'],
    {windowsHide:true,timeout:10000,encoding:'utf8',env:{...process.env,DAMAR_DATA_ROOT:dir,DAMAR_CORE_URL:address}});
  assert.equal(cli.status,0,cli.stdout+cli.stderr);
  const routes = ['tools','plugins','mcp/servers','agents','safety','memory/stats','context'];
  const statuses = {};
  for(const route of routes){
    const response = await fetch(address+'/api/v1/console/'+route,{headers:{authorization:'Bearer '+read('console-credentials').console},signal:AbortSignal.timeout(6000)});
    statuses[route]=response.status;
    await response.arrayBuffer();
  }
  assert.deepEqual(statuses,Object.fromEntries(routes.map(r=>[r,200])));
});
