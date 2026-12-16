// Model all garments in the GLB bind pose. Interpolate ring dimensions and
// skin across joints so folds follow the elbows and knees instead of clipping.
function tailorFigure(rig, skeleton, id, palette, pickables) {
  const T=THREE;
  const metal = new T.MeshStandardMaterial({color:0xb17325,roughness:.38,metalness:.84,envMapIntensity:.72});
  const cloth = (color,r=.82)=>new T.MeshStandardMaterial({color:new T.Color(color).multiplyScalar(.44),roughness:r,metalness:0,
    normalMap:palette.weave,normalScale:new T.Vector2(.3,.3),side:T.DoubleSide});
  const wool=cloth(palette.coat), brocade=wool.clone(), trousers=cloth(0x0d0d15);
  const hide=cloth(0x231817,.54), sole=cloth(0x0a0809,.75), silk=cloth(palette.trim,.64);
  silk.color.multiplyScalar(.5);
  hide.color.multiplyScalar(.58);
  weaveBeskap(brocade,id);
  const boneIndex = new Map(skeleton.bones.map((b,i)=>[b.name,i]));
  const detail = new T.Group();
  rig.root.add(detail);
  function piece(geo,mat,skinned=true){
    const mesh=skinned?new T.SkinnedMesh(geo,mat):new T.Mesh(geo,mat);
    if(skinned)mesh.bind(skeleton,new T.Matrix4());
    mesh.castShadow=mesh.receiveShadow=true;
    mesh.frustumCulled=false;
    mesh.userData={...rig.root.userData};
    pickables.push(mesh);
    detail.add(mesh);
    return mesh;
  }
  // Each row holds height, lateral radius, depth, forward offset and lateral offset in mm.
  function form(rows,material,weights,{side=1,slope=0,folds=0,grain=0,steps=40}={}){
    const pos=[],uv=[],idx=[],weights4=[],bones4=[],tints=[];
    for(let i=0;i<rows.length;i++){
      const [y,w,d,z=0,x=0]=rows[i];
      const [first,second=first,blend=0]=weights(y);
      if(!boneIndex.has(first)||!boneIndex.has(second))throw Error('Missing joint '+first);
      for(let j=0;j<=steps;j++){
        const a=j/steps*Math.PI*2, sn=Math.sin(a), cs=Math.cos(a);
        const wave=folds*(.57*Math.sin(a*11+y*.007)+.43*Math.cos(a*7+y*.022));
        const ripple=grain*Math.sin(y*.133+sn*3+cs*2);
        const radius=w+wave+ripple;
        const dy=radius*sn*Math.sin(slope);
        pos.push(.001*side*(x+radius*sn*Math.cos(slope)),.001*(y+dy),.001*(z+(d+wave+ripple)*cs));
        uv.push(j/steps,(y+dy)/310);
        const shade=1+wave*.018+ripple*.033;
        tints.push(shade,shade,shade);
        bones4.push(boneIndex.get(first),boneIndex.get(second),0,0);
        weights4.push(1-blend,blend,0,0);
        if(i&&j){
          const c=i*(steps+1)+j,b=c-steps-1;
          if(side>0)idx.push(b-1,b,c,b-1,c,c-1);
          else idx.push(b-1,c,b,b-1,c-1,c);
        }
      }
    }
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
    g.setAttribute('color',new T.Float32BufferAttribute(tints,3));
    g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
    g.setAttribute('skinIndex',new T.Uint16BufferAttribute(bones4,4));
    g.setAttribute('skinWeight',new T.Float32BufferAttribute(weights4,4));
    g.setIndex(idx);g.computeVertexNormals();
    material.vertexColors=true;
    return piece(g,material);
  }
  const smooth=(v,a,b)=>T.MathUtils.smoothstep(v,a,b);
  const trunk=y=>y>1150?['Spine','Chest',smooth(y,1150,1320)]:['Hips','Spine',smooth(y,956,1140)];
  const chest=id==='heavy'?1.08:1;
  form([[861,219,158],[914,192,146],[966,184,142],[988,191,143],[1003,185,139],
    [1022,190,145],[1040,184,140],[1070,191,143],[1092,190,140],[1134,201,144],
    [1172,212,149],[1240,224,162],[1310,234,165],[1370,237,145],[1416,221,119],
    [1446,170,108],[1468,101,91],[1484,83,78]].map(([y,w,d])=>[y,w*chest,d]),
    brocade,trunk,{folds:3.1,steps:72});
  form([[1456,116,99],[1482,88,86],[1517,83,78]],silk,trunk);
  form([[1514,85,80],[1518,85,80]],metal,trunk);
  form([[1473,100,97],[1477,98,94]],metal,trunk);
  form([[965,203,156],[969,204,157]],metal,trunk);
  form([[912,210,165],[917,212,166]],metal,trunk);
  // Woven waist wrap and piping.
  for(let i=0;i<4;i++)form([[902+i*16,207-i*3,161-i*2],[912+i*16,208-i*3,164-i*2],
    [922+i*16,206-i*3,162-i*2]],silk,trunk,{folds:1.3});
  for(const side of [-1,1]){
    const suffix=side>0?'_L':'_R';
    const arm=y=>y>1360?['UpperArm'+suffix,'Shoulder'+suffix,smooth(y,1360,1500)*.64]:
      ['ForeArm'+suffix,'UpperArm'+suffix,smooth(y,1155,1255)];
    const leg=y=>['Shin'+suffix,'Thigh'+suffix,smooth(y,401,533)];
    const ankle=y=>['Foot'+suffix,'Shin'+suffix,smooth(y,88,157)];
    const sleeve=[[1001,39,42],[1035,48,50],[1060,55,53],[1073,55,55],[1083,52,56],
      [1095,60,60],[1110,58,59],[1142,64,64],[1157,65,62],[1167,59,61],[1182,67,67],
      [1190,62,62],[1203,66,66],[1225,69,65],[1232,66,63],[1245,73,70],[1275,75,78],
      [1310,81,82],[1370,84,84],[1410,92,92],[1440,81,81],[1462,56,64],[1474,18,22]];
    function armRow([y,w,d]){
      const k=Math.min(1,Math.max(0,(y-1005)/200));
      return [y,w,d,20-40*k,575-(y-1005)*.867];
    }
    // Raised embroidered arm bands and layered shoulder seams.
    for(const [y,r] of [[1301,90],[1313,91],[1386,96]]){
      form([[y,r,r],[y+5,r+1,r+1]].map(armRow),metal,arm,{side,slope:.72});
    }
    form([[1317,89,89],[1342,92,92],[1386,94,94]].map(armRow),silk,arm,{side,slope:.72});
    form(sleeve.map(armRow),wool,arm,{side,slope:.72,folds:3,grain:2});
    form([[991,44,46],[1004,51,51],[1041,56,56],[1051,58,58]].map(armRow),hide,arm,{side,slope:.72});
    for(const y of [998,1036,1045]){
      const r=y<1020?52:59;
      form([[y,r,r],[y+4,r,r]].map(armRow),metal,arm,{side,slope:.72});
    }
    form([[285,60,64],[314,66,70],[334,69,73],[350,76,74],[366,71,72],[386,79,80],
      [407,74,79],[427,81,82],[456,83,88],[482,86,90],[523,81,92],[588,89,95],[642,92,98],
      [755,95,114],[833,100,121],[905,94,122]].map(([y,w,d])=>[y,w,d,3,102]),trousers,leg,{side,folds:3.3,grain:2});
    // Shoes have a shaped last, stacked welt, heel, instep and calf straps.
    const shoe=rows=>rows.map(row=>[...row,102]);
    form(shoe([[0,51,119,40],[4,61,135,44],[16,62,136,44],[21,61,134,44]]),sole,ankle,{side});
    form(shoe([[18,61,134,44],[24,62,134,44],[28,59,131,44]]),hide,ankle,{side});
    form(shoe([[25,59,130,44],[43,60,128,43],[55,57,124,41],[64,55,94,16],[83,53,78,4],
      [106,50,65,-4],[121,53,66,-6],[137,51,62,-6],[159,58,68,-8],[185,57,65,-9],
      [228,65,73,-10],[288,73,81,-7],[322,75,83,-4],[332,70,79,-2]]),hide,ankle,{side,folds:1.25});
    for(const [y,w,d,z] of [[140,58,68,-6],[264,74,81,-7],[306,78,85,-4]]){
      form(shoe([[y,w,d,z],[y+16,w+1,d+1,z]]),sole,ankle,{side});
      form(shoe([[y+12,w+2,d+2,z],[y+15,w+2,d+2,z]]),metal,ankle,{side});
    }
    const hand=rig.bones['Hand'+suffix],raw=window.DAMAR_PORTRAITS.hand;
    const decode=(key,Type)=>new Type(Uint8Array.from(atob(raw[key]),c=>c.charCodeAt(0)).buffer);
    const geo=new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(Float32Array.from(decode('pos',Int16Array),n=>n/100000),3));
    geo.setIndex(new T.BufferAttribute(decode('index',Uint16Array),1));geo.computeVertexNormals();
    const skin=new T.MeshStandardMaterial({color:new T.Color(palette.skin).convertSRGBToLinear(),roughness:.61});
    const palm=piece(geo,skin,false);
    hand.add(palm);
    palm.scale.x=side;
    palm.quaternion.copy(hand.userData.charBindInvQ).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0,0,1),side*.70));
  }
}
