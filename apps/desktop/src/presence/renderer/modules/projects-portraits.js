// Original portrait assemblies on the imported Head pivot. Model coordinates are
// millimetres. Geometry, age/shape blends and UV atlas are local CC0 assets.
const portraitTextures = (() => {
  const loader = new THREE.TextureLoader();
  const {albedo, normal} = window.DAMAR_PORTRAITS;
  const map = loader.load(albedo);
  map.encoding = THREE.sRGBEncoding;
  map.anisotropy = 4;
  return {map, normalMap:loader.load(normal)};
})();

function sculptPortrait(head, archetype, complexion, identity, pickables) {
  const T = THREE, data = window.DAMAR_PORTRAITS;
  const model = data.chars[archetype];
  const decode = (text, Type) => new Type(Uint8Array.from(atob(text), c=>c.charCodeAt(0)).buffer);
  const xyz = text => new T.Float32BufferAttribute(Float32Array.from(decode(text,Int16Array), v=>v*.01),3);
  const group = new T.Group();
  group.scale.setScalar(.00109);
  group.position.y = -.005;
  head.add(group);
  const add = (geometry, material, parent=group) => {
    const mesh = new T.Mesh(geometry,material);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData = {...identity};
    parent.add(mesh);
    pickables.push(mesh);
    return mesh;
  };
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', xyz(model.pos));
  geo.setAttribute('uv', new T.BufferAttribute(decode(data.uv,Uint16Array),2,true));
  geo.setIndex(new T.BufferAttribute(decode(data.index,Uint16Array),1));
  geo.computeVertexNormals();
  geo.morphTargetsRelative = true;
  geo.morphAttributes.position = [xyz(data.lids),xyz(data.mouth),xyz(data.brow)];
  const bronze = new T.Color(complexion).convertSRGBToLinear();
  const skin = new T.MeshStandardMaterial({...portraitTextures, normalScale:new T.Vector2(.46,.46),
    color:bronze.clone().lerp(new T.Color(.64,.85,1),.63),
    roughness:.58, metalness:0, envMapIntensity:.48,
    emissive:bronze.clone().multiplyScalar(.058)});
  const face = add(geo,skin);
  // Subtle beard shadow, capillary warmth and skin grain in bind space.
  skin.customProgramCacheKey = () => 'portrait-skin';
  skin.onBeforeCompile = shader => {
    shader.uniforms.beard = {value: ({heavy:.87,sovereign:.38,crown:.39,archer:.16})[archetype] || .08};
    shader.vertexShader = 'varying vec3 bindPoint;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>','#include <begin_vertex>\n bindPoint=position;');
    shader.fragmentShader = 'varying vec3 bindPoint; uniform float beard;\n'+shader.fragmentShader.replace(
      '#include <color_fragment>',`#include <color_fragment>
        vec3 p = bindPoint;
        float x=abs(p.x);
        float lip=1.-smoothstep(.6,1.,length(vec2(p.x*.031,(p.y-47.)*.077)));
        float jaw=(1.-smoothstep(5.+x*.52,45.+x*.74,p.y))*smoothstep(-1.,65.,p.z);
        float moustache=(1.-smoothstep(.55,1.,length(vec2(x/32.,(p.y-62.+x*.34)/10.))))*smoothstep(82.,98.,p.z);
        float grain=fract(sin(dot(floor(p*1.6),vec3(31.15,53.52,7.34)))*22191.17);
        float stubble=clamp(jaw+moustache,0.,1.)*(1.-lip)*beard;
        diffuseColor.rgb*=mix(vec3(1.),vec3(.17,.20,.24),stubble*(.79+.22*grain));
        float luma = dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
        diffuseColor.rgb = mix(diffuseColor.rgb,vec3(luma),.21+.10*lip);
      `);
  };
  const sphere = new T.SphereGeometry(1,32,24);
  const mat = (hex,r=.5,m=0) => new T.MeshStandardMaterial({color:new T.Color(hex).convertSRGBToLinear(),roughness:r,metalness:m});
  function oval(material,x,y,z,a,b,c,parent) {
    const mesh = add(sphere,material,parent);
    mesh.position.set(x,y,z);
    mesh.scale.set(a,b,c);
    return mesh;
  }
  const [ex,ey,ez] = model.eye;
  const hair = mat(archetype==='crown'?0x393233:0x20191c,.54);
  const gold = mat(0xe6ad55,.34,.78);
  const accent = mat({sovereign:0xc33122,heavy:0xc35425,crown:0x35ac9e,archer:0x26996e,prism:0x336cce,shield:0x95356e}[archetype],.17,.31);
  const pupils = [];
  for(const side of [-1,1]){
    const eye = new T.Group();
    eye.position.set(ex*side,ey,ez);
    group.add(eye);
    pupils.push(eye);
    const sclera=oval(mat(0xb6a399,.32),0,0,0,16.4,15.8,16.9,eye);
    sclera.castShadow = false;
    const iris=oval(mat(0x321e18,.23),0,0,15.35,6.8,6.8,1.9,eye);
    const pupil=oval(mat(0x09060a,.18),0,0,16.86,3.8,3.8,.6,eye);
    const glint=oval(new T.MeshBasicMaterial({color:0xffecd2}),-2.3,2.4,17.24,.81,.81,.51,eye);
    for(const item of [iris,pupil,glint]) item.castShadow=false;
    oval(gold,side*85,77,2,4.6,6,4.6);
  }
  // Flattened tapered locks, with ridges running in the direction of the comb.
  // Merge the entire groom into one draw call per character.
  const points=[], colors=[], indices=[];
  function lock(path, radius, flat, tint, twist=0) {
    const curve=new T.CatmullRomCurve3(path.map(p=>new T.Vector3(...p)));
    const N=18, sides=10, frames=curve.computeFrenetFrames(N,false);
    const first=points.length/3;
    for(let j=0;j<=N;j++){
      const u=j/N, p=curve.getPointAt(u), r=radius*(.035+Math.pow(Math.sin(Math.PI*u),.58)*(1.3-.58*u));
      for(let k=0;k<sides;k++){
        const a=k*2*Math.PI/sides;
        const offset=frames.normals[j].clone().multiplyScalar(Math.cos(a)*r)
          .addScaledVector(frames.binormals[j],Math.sin(a)*r*flat)
          .applyAxisAngle(frames.tangents[j],twist*u);
        points.push(...p.clone().add(offset).toArray());
        const v=tint*(.56+.36*Math.sin(Math.PI*u)+.15*(k%2));
        colors.push(v,v*.87,v*.85);
        if(j<N){
          const h=first+j*sides, i=h+k, b=h+(k+1)%sides;
          indices.push(i,b,i+sides,b,b+sides,i+sides);
        }
      }
    }
  }
  const long = ['archer','shield'].includes(archetype);
  const heavy = archetype==='heavy', king=archetype==='sovereign';
  const dir = ['archer','prism'].includes(archetype)?-1:1;
  // Hairline hugs the temples and nape using a varying lower latitude.
  const scalp = new T.PlaneGeometry(1,1,72,24);
  const vertices = scalp.attributes.position;
  for(let i=0;i<vertices.count;i++){
    const a=vertices.getX(i)*2*Math.PI;
    const maxAngle=1.21+1.16*(1-Math.cos(a))*.5+.09*Math.sin(3*a)**2;
    const b=(.5-vertices.getY(i))*maxAngle;
    vertices.setXYZ(i,89*Math.sin(b)*Math.sin(a),146+114*Math.cos(b),
      123*Math.sin(b)*Math.cos(a)-4);
  }
  scalp.computeVertexNormals();
  hair.side=T.DoubleSide;
  add(scalp,hair);
  for(let i=0;i<30;i++){
    const f=(i-14.5)/14.5, s=f*dir, edge=Math.abs(f);
    const rise=(heavy?2:9)*(1-edge);
    lock([[s*79,184-39*edge,107-60*edge*edge],
      [s*81-12*dir,215-39*edge,105-54*edge*edge],
      [s*68-19*dir,252+rise-29*edge,46],
      [s*70,242-41*edge,-62],
      [s*52,184-36*edge,-120]],11+2*Math.cos(i),.78,.64+.52*Math.sin(1.7*i)**2,.49);
  }
  for(const side of [-1,1]){
    for(let i=0;i<12;i++){
      const k=i/11;
      lock([[side*(76+3*k),124+58*k,48+9*k],
        [side*(85+1*k),143+40*k,-2],
        [side*81,128+41*k,-73],
        [side*(long?58:35),long?16+70*k:79+58*k,-105]],9,.7,.69+k*.35);
    }
    if(long) lock([[side*62,216,67],[side*83,175,69],[side*79,124,57],[side*87,85,32]],6,.64,1);
  }
  if(long || king) {
    oval(hair,0,221,-84,54,51,54);
    oval(gold,0,218,-61,55,6,45);
  }
  // Fit tapered brows to the actual forehead of each morph.
  const probe=new T.Raycaster();
  function surface(x,y) {
    probe.set(new T.Vector3(x,y,180),new T.Vector3(0,0,-1));
    return probe.intersectObject(face,false)[0]?.point.z ?? 90;
  }
  for(const side of [-1,1]){
    const ridge=[];
    for(let i=0;i<=9;i++){
      const u=i/9, x=side*(12+48*u);
      const y=138+6*Math.sin(2.85*u)+(heavy?5*u:0);
      ridge.push([x,y,surface(x,y)+1.1]);
    }
    for(let i=0;i<4;i++)lock(ridge.map(([x,y,z])=>[x,y+(i-1.5)*1.24,z]),1.4,.72,1.25+i*.14);
  }
  const groom = new T.BufferGeometry();
  groom.setAttribute('position',new T.Float32BufferAttribute(points,3));
  groom.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  groom.setIndex(indices);
  groom.computeVertexNormals();
  const strands=hair.clone();
  strands.vertexColors=true;
  add(groom,strands);
  // Curved gilded fillet, rising at the temples and around the centre stone.
  function diadem(y,h,r,material){
    const strip=new T.PlaneGeometry(1,1,96,6);
    const pos=strip.attributes.position;
    for(let i=0;i<pos.count;i++){
      const a=pos.getX(i)*2*Math.PI, v=pos.getY(i)+.5;
      const front=Math.exp(-a*a*8);
      const edge=king?24:archetype==='crown'?18:6;
      const w=r+6+2*Math.sin(Math.PI*v);
      pos.setXYZ(i, Math.sin(a)*w,y+h*v+10*Math.cos(a*2)+edge*front*(.2+v),
        Math.cos(a)*(w+28)+1);
    }
    strip.computeVertexNormals();
    material.side=T.DoubleSide;
    add(strip,material);
  }
  if(!heavy){
    diadem(161,king?24:14,91,king?gold:mat(0x342126));
    diadem(160,2.3,93,gold);
    oval(gold,0,king?187:178,128,king?12:8,king?19:11,5);
    oval(accent,0,king?187:178,132,king?8:5,king?14:7,4);
  }
  return {face,pupils};
}

function expressPortrait(rig,t,phase,speaking) {
  const {face,pupils}=rig.portrait;
  const cycle=(t+phase*1.67)%(3.91+phase*.19);
  const blink=1-THREE.MathUtils.smoothstep(Math.abs(cycle-.17),.012,.113);
  const look=Math.tanh(3*Math.sin(.86*t+phase));
  face.morphTargetInfluences[0]=blink;
  face.morphTargetInfluences[1]=speaking ? .10+.095*Math.sin(18*t)*Math.cos(7*t):.004;
  face.morphTargetInfluences[2]=.09*Math.sin(1.6*t+phase)+.09;
  for(const eye of pupils){
    eye.rotation.y=.088*look-.038*Math.sign(eye.position.x);
    eye.rotation.x=.03+.04*Math.sin(.96*t);
    eye.visible=blink<.92;
  }
}
// Weave in bind coordinates so the diagonal panels deform with each skinned tunic.
function weaveBeskap(material, archetype) {
  const styles = {
    sovereign: [0x801929, 1, 4], crown: [0xcb8b40, -1, 6],
    heavy: [0x6e2b20, 1, 8], archer: [0x106152, -1, 4],
    prism: [0x314e9e, 1, 6], shield: [0x86205d, -1, 8]
  };
  const [dye, direction, petals] = styles[archetype];
  material.customProgramCacheKey = () => 'foundry-brocade-v1';
  material.onBeforeCompile = shader => {
    shader.uniforms.thread = { value: new THREE.Color(dye).convertSRGBToLinear() };
    shader.uniforms.motif = { value: new THREE.Vector2(direction, petals) };
    shader.vertexShader = 'varying vec3 tailoring;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n tailoring = position;');
    shader.fragmentShader = 'uniform vec3 thread; uniform vec2 motif; varying vec3 tailoring;\n' +
      shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        vec2 coord = vec2(tailoring.x * motif.x, tailoring.y - 1.19);
        vec2 weaveUV = mat2(.80,-.60,.60,.80) * coord;
        float border = abs(weaveUV.x);
        float front = smoothstep(.04,.09,tailoring.z);
        float panel = 1. - smoothstep(.043,.046,border);
        float piping = 1. - smoothstep(.001,.0028,abs(border-.039));
        vec2 local = fract(weaveUV/.066+.5)-.5;
        float radial = length(local) - .25 - .086*cos(motif.y*atan(local.y,local.x+.00001));
        float stitching = 1.-smoothstep(.018,.052,abs(radial));
        float fade = 1.-smoothstep(.0006,.004,length(fwidth(coord)));
        vec3 silk = thread*(.8+.25*cos(weaveUV.x*240.));
        silk += vec3(.49,.245,.06)*(piping+.46*stitching*fade);
        diffuseColor.rgb = mix(diffuseColor.rgb*(1.+.12*stitching*fade),silk,panel*front);
      `);
  };
}
