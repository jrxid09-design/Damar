// Two-bone reach for the seated pose. Solve in character space and keep
// elbows outside the torso, with the wrists just over the knees.
function restArms(rig, blend, gesture, t) {
  const T=THREE, V=T.Vector3, Q=T.Quaternion;
  const inv=rig.root.getWorldQuaternion(new Q()).invert();
  const q=(bone)=>inv.clone().multiply(bone.getWorldQuaternion(new Q()));
  function orient(bone,rotation) {
    bone.quaternion.slerp(q(bone.parent).invert().multiply(rotation).multiply(bone.userData.charBindQ),blend);
  }
  for(const side of [-1,1]){
    const suffix=side>0?'_L':'_R';
    const upper=rig.bones['UpperArm'+suffix], fore=rig.bones['ForeArm'+suffix], hand=rig.bones['Hand'+suffix];
    const start=rig.root.worldToLocal(upper.getWorldPosition(new V()));
    const goal=new V(side*.155,(rig.lowPoly ? 1.053 : 1.015)+(side<0 ? .025+.16*gesture:0),.305);
    const axis=goal.clone().sub(start), length=Math.min(.561,axis.length());
    axis.normalize();
    const along=(length*length+.2975**2-.2655**2)/(2*length);
    const pole=new V(side*.64,-.2,-.66);
    pole.addScaledVector(axis,-axis.dot(pole)).normalize();
    const elbow=start.clone().addScaledVector(axis,along).addScaledVector(pole,Math.sqrt(Math.max(0,.2975**2-along**2)));
    const turn=(dir,end)=>new Q().setFromUnitVectors(dir.normalize(),end.normalize());
    orient(upper,turn(new V(side*.20,-.22,-.01),elbow.clone().sub(start)));
    orient(fore,turn(new V(side*.17,-.20,.04),goal.clone().sub(elbow)));
    const palm=new Q().setFromEuler(new T.Euler(-.17,-side*.31,0));
    const basis=new T.Matrix4().makeBasis(new V(0,side,0),new V(0,0,-1),new V(-side,0,0));
    palm.multiply(new Q().setFromRotationMatrix(basis)).multiply(new Q().setFromAxisAngle(new V(0,0,1),-side*.70));
    orient(hand,palm);
  }
}

// Character-space controllers. Timings are seconds; offsets are in metres.
function weightShift(pose, id, t, phase) {
  const rhythm=t*(.39+.037*phase)+phase*1.37;
  const lean=Math.tanh(1.85*Math.sin(rhythm+.33*Math.sin(.61*t)));
  const breath=Math.sin(1.55*t+phase)+.26*Math.sin(3.03*t+phase);
  const turn=Math.tanh(2.1*Math.sin(t*.78+phase));
  const glance=Math.tanh(3*Math.sin(t*.67+phase+.29));
  const accent=(1+Math.cos(.94*t+phase))*.5;
  const weight=id==='werkudara' ? .135:.08;
  const left=id==='janaka'||id==='sadewa'||id==='werkudara';
  const bent=left?'L':'R';
  const reach=(id==='puntadewa' ? .85:.25)+accent*.35;
  pose.hipsOffset=[.041*lean,-.016-.004*Math.abs(lean)];
  pose.hips=[.028,.084*lean,-.042*lean];
  pose.spine=[.025+.014*breath,-.09*lean,.063*lean];
  pose.chest=[-.04+.012*breath,.09*turn+.06*lean,-.038*lean];
  pose.neck=[-.024,.115*glance,-.026*lean];
  pose.head=[.033+.058*Math.sin(.73*t+phase),.22*glance+.04*Math.sin(t*1.4),-.047*turn];
  for (const [s,key] of [[1,'L'],[-1,'R']]){
    const active=key===bent;
    const slack=.5-.5*lean*s;
    pose['thigh'+key]=[-.06-.09*slack,.07*s,weight*s];
    pose['shin'+key]=[.1+.19*slack,0,0];
    pose['foot'+key]=[-.045-.10*slack,.14*s,-weight*s];
    pose['shoulder'+key]=[.04*slack,-.06*turn,-s*(.04+.036*slack+.01*breath)];
    pose['upperArm'+key]=[.10+.075*lean*s,active?-.22*s:.025*s,-s*(active ? .47:.53)];
    pose['foreArm'+key]=[active?-.42-reach:-.24-.07*turn,-s*(active ? .42:.05),-s*(active ? .22:.035)];
    pose['hand'+key]=[.08*turn,-.14*s,s*(active ? .51:.13)];
  }
  return pose;
}

// Keep the stance shoe stationary along the path. During recovery the toe
// clears the ground first and the heel comes down before the next contact.
function solveStride(rig) {
  const T=THREE,V=T.Vector3,Q=T.Quaternion;
  const inverse=rig.root.getWorldQuaternion(new Q()).invert();
  const hip=rig.bones.Hips;
  const desired=[];
  let drop=0;
  for(const side of [1,-1]){
    const suffix=side===1?'_L':'_R';
    const u=(rig.stride/(2*Math.PI)+(side>0?0:.5))%1;
    const swing=Math.max(0,(u-.54)/.46);
    const flex=Math.sin(swing*Math.PI);
    const z=swing>0?-.378+.756*T.MathUtils.smootherstep(swing,0,1):.378-1.4*u;
    const pitch=.38*flex*Math.cos(swing*Math.PI)-.08*Math.exp(-u*21);
    const foot=new V(side*(.106+.018*flex),.08+.13*flex+.095*Math.abs(pitch),z);
    const thigh=rig.bones['Thigh'+suffix];
    const origin=rig.root.worldToLocal(thigh.getWorldPosition(new V()));
    const height=Math.sqrt(.799**2-(origin.x-foot.x)**2-(origin.z-foot.z)**2);
    drop=Math.max(drop,origin.y-foot.y-height);
    desired.push({side,suffix,foot,thigh,pitch});
  }
  hip.position.y-=drop;
  function aim(bone,direction,rest) {
    const parentQ=inverse.clone().multiply(bone.parent.getWorldQuaternion(new Q()));
    const q=new Q().setFromUnitVectors(rest.normalize(),direction.normalize());
    bone.quaternion.copy(parentQ.invert().multiply(q).multiply(bone.userData.charBindQ));
  }
  for(const {side,suffix,foot,thigh,pitch} of desired){
    const start=rig.root.worldToLocal(thigh.getWorldPosition(new V()));
    const axis=foot.clone().sub(start);
    const d=axis.length();
    axis.normalize();
    const along=(d*d+.410**2-.3905**2)/(2*d);
    const pole=new V(side*.095,0,1);
    pole.addScaledVector(axis,-axis.dot(pole)).normalize();
    const knee=start.clone().addScaledVector(axis,along).addScaledVector(pole,Math.sqrt(Math.max(0,.410**2-along**2)));
    aim(thigh,knee.clone().sub(start),new V(0,-.410,.010));
    const shin=rig.bones['Shin'+suffix];
    aim(shin,foot.clone().sub(knee),new V(0,-.390,-.020));
    const boot=rig.bones['Foot'+suffix];
    const parentQ=inverse.clone().multiply(shin.getWorldQuaternion(new Q()));
    boot.quaternion.copy(parentQ.invert().multiply(new Q().setFromEuler(new T.Euler(pitch,.07*side,0))).multiply(boot.userData.charBindQ));
  }
}
