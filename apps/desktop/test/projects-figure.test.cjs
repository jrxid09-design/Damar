'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const THREE = require('../src/presence/renderer/vendor/three.min.js');
const { resolve, SCHEME } = require('../src/presence/renderer-files.cjs');
const runtime = vm.createContext({ THREE, window: {} });
function load(file) {
  const result = resolve(SCHEME + '://app/modules/' + file);
  assert.equal(result.status, 200);
  return new vm.Script(result.body.toString(), { filename: file });
}
load('projects-motion.js').runInContext(runtime);
test('Foundry assets resolve offline and all face poses have matching topology', () => {
  load('projects-portraits.js');
  load('projects-wardrobe.js');
  load('assets/portrait-mesh.js').runInContext(runtime);
  const data = runtime.window.DAMAR_PORTRAITS;
  const bytes = key => Buffer.from(key, 'base64').length;
  const size = bytes(data.uv)/4;
  assert.equal(Object.keys(data.chars).length,6);
  assert.equal(new Set(Object.values(data.chars).map(c=>c.pos)).size,6);
  for(const shape of [...Object.values(data.chars).map(c=>c.pos),data.lids,data.mouth,data.brow]){
    assert.equal(bytes(shape),6*size);
  }
  const index = Buffer.from(data.index,'base64');
  for(let i=0;i<index.length;i+=2) assert.ok(index.readUInt16LE(i)<size);
  assert.match(data.albedo,/^data:image\/webp;base64,/);
  assert.match(data.normal,/^data:image\/webp;base64,/);
});
test('Idle characters shift weight and use asymmetric gestures',()=>{
  const a=runtime.weightShift({},'janaka',1,0);
  const b=runtime.weightShift({},'janaka',6,0);
  assert.notEqual(a.hipsOffset[0],b.hipsOffset[0]);
  assert.notEqual(a.foreArmL[0],a.foreArmR[0]);
  assert.notEqual(a.head[1],b.head[1]);
});
test('Stance foot stays planted through two strides even on a rotated and scaled root',()=>{
  const root=new THREE.Group(), bones={};
  root.scale.setScalar(1.24);
  root.rotation.y=.91;
  function bone(name,parent,x,y,z){
    const b=bones[name]=new THREE.Bone();
    b.userData.charBindQ=new THREE.Quaternion();
    b.position.set(x,y,z);
    parent.add(b);
    return b;
  }
  const hip=bone('Hips',root,0,.9,0);
  for(const s of [1,-1]){
    const end=s===1?'_L':'_R';
    const thigh=bone('Thigh'+end,hip,s*.102,-.02,0);
    const knee=bone('Shin'+end,thigh,0,-.41,.01);
    bone('Foot'+end,knee,0,-.39,-.02);
  }
  let peak=0;
  for(let i=0;i<120;i++){
    hip.position.y=.88;
    runtime.solveStride({root,bones,stride:i/60*2*Math.PI});
    const p=root.worldToLocal(bones.Foot_L.getWorldPosition(new THREE.Vector3()));
    assert.ok(Number.isFinite(p.y) && p.y>=.078);
    const u=(i%60)/60;
    if(u<=.54) assert.ok(Math.abs(p.z+1.4*u-.378)<.001);
    peak=Math.max(peak,p.y);
  }
  assert.ok(peak>.19);
});

test('Low figures share two baked maps, one material and centered skin coordinates', () => {
  load('assets/foundry-low.js').runInContext(runtime);
  const bytes = Buffer.from(runtime.window.FOUNDRY_LOW_B64, 'base64');
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const glb = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  assert.equal(glb.materials.length, 1);
  assert.equal(glb.images.length, 2);
  const material = glb.materials[0];
  assert.ok(material.normalTexture);
  assert.ok(material.pbrMetallicRoughness.baseColorTexture);
  assert.equal(material.pbrMetallicRoughness.metallicRoughnessTexture, undefined);
  const actors = glb.nodes.filter(node => node.mesh !== undefined);
  assert.deepEqual(actors.map(a => a.name).sort(), ['damar','janaka','nakula','puntadewa','sadewa','werkudara']);
  for (const actor of actors) {
    const { primitives } = glb.meshes[actor.mesh];
    assert.equal(primitives.length, 1);
    const { attributes, indices, material } = primitives[0];
    assert.equal(material, 0);
    assert.ok(glb.accessors[indices].count / 3 <= 12500);
    const position = glb.accessors[attributes.POSITION];
    assert.ok(Math.abs(position.min[0] + position.max[0]) < .1);
    assert.ok(position.max[1] > 1.7 && Math.abs(position.min[1]) < .025);
    for (const key of ['TEXCOORD_0', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0']) {
      assert.equal(glb.accessors[attributes[key]].count, position.count);
    }
    assert.ok(glb.skins[actor.skin].joints.every(i => glb.nodes[i].name.startsWith(actor.name + '__')));
  }
});
