const test=require('node:test'),assert=require('node:assert/strict');
test('npm test discovers all desktop regression files',()=>{
  const scripts=require('../../../package.json').scripts;
  assert.ok(scripts.test.includes('apps/desktop/test/*.test.cjs'));
});
