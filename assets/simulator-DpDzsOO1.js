import{$ as s,A as o,At as e,B,Bn as i,C as a,Cn as t,Ct as n,Dn as c,Dt as l,E as u,Et as d,F as f,Ft as p,G as m,Gn as h,H as g,Hn as _,I as v,In as y,It as b,J as ee,Jn as x,Kn as te,Ln as S,Lt as C,Mt as w,Nt as ne,Ot as re,P as T,Pn as E,Pt as D,S as ie,Sn as O,St as r,Tt as A,U,Un as ae,Ut as oe,V,Vn as N,W as P,Wn as se,X as ce,Xn as F,Y as I,Yn as le,Z as ue,_ as de,_t as fe,a as L,at as pe,bt as R,c as z,d as me,dr as he,dt as ge,er as _e,f as et,fr as tt,ft as nt,g as k,gt as M,h as H,ht as j,it as rt,j as it,jt as at,k as ot,kn as st,kt as ct,l as lt,lr as W,lt as G,mr,mt as dt,n as ft,nt as pt,o as mt,ot as ht,p as K,pt as q,q as gt,qn as _t,rt as en,st as tn,tt as nn,ur as J,ut,v as an,w as on,wn as sn,wt as cn,xt as ln,y as un,zn as dn}from"./three.core-DB4u6U0d.js";import{n as fn,r as pn,t as mn}from"./three.module-Wrw8w3C8.js";var hn=.1786178958448091,gn=-.2123418310626054,_n=-.0662645826698185,er=[hn,_n,.7752933736500187,_n,hn],tr=[(1-2*gn)/2,gn,gn,(1-2*gn)/2],nr=.02,rr=1e-4,ir=.12,ar=1.75,or={soft:.005,contain:!0,containR:3,containK:1,containDamp:.5},sr=class{constructor(e,t={}){this.p={...or,...t},this.m=Float64Array.from([...e.mass,0]),this.M=this.m[0]+this.m[1]+this.m[2];let n=this.M-Math.min(...e.mass);this.sub=Math.max(1,Math.ceil(rr/(ir*Math.sqrt(this.p.soft**3/n)))),this.dt=rr/this.sub,this.x=Float64Array.from(e.pos.flat()),this.v=Float64Array.from(e.vel.flat()),this.a=new Float64Array(12),this.damp=new Float64Array(9),this.com=new Float64Array(3),this.steps=0,this.dissipated=0,this.crashed=-1,this.E0=this.energy();let r=this.kinetic();this.scale=r+Math.abs(this.E0-r)||1}get t(){return this.steps*this.dt}centerOfMass(){let{m:e,x:t,com:n}=this;for(let r=0;r<3;r++)n[r]=(e[0]*t[r]+e[1]*t[3+r]+e[2]*t[6+r])/this.M;return n}accelerations(){let{x:e,v:t,a:n,m:r,M:i,p:a,damp:o}=this,s=a.soft*a.soft;n.fill(0),o.fill(0);for(let t=0;t<3;t++)for(let i=t+1;i<4;i++){let a=t*3,o=i*3,c=e[o]-e[a],l=e[o+1]-e[a+1],u=e[o+2]-e[a+2],d=c*c+l*l+u*u+s,f=1/(d*Math.sqrt(d)),p=r[i]*f,m=r[t]*f;n[a]+=p*c,n[a+1]+=p*l,n[a+2]+=p*u,n[o]-=m*c,n[o+1]-=m*l,n[o+2]-=m*u}if(!a.contain)return;let c=this.centerOfMass(),l=a.containK*i;for(let s=0;s<3;s++){let u=s*3,d=e[u]-c[0],f=e[u+1]-c[1],p=e[u+2]-c[2],m=Math.sqrt(d*d+f*f+p*p);if(m<=a.containR)continue;let h=[d/m,f/m,p/m],g=0;for(let e=0;e<3;e++)g+=(t[u+e]-(r[0]*t[e]+r[1]*t[3+e]+r[2]*t[6+e])/i)*h[e];let _=l*(m-a.containR),v=g>0?a.containDamp*g:0;for(let e=0;e<3;e++)for(let t=0;t<3;t++){let a=+(t===s)-r[s]/i;n[t*3+e]-=a*(_+v)*h[e],o[t*3+e]-=a*v*h[e]}}}step(){let{x:e,v:t,a:n,m:r,damp:i,dt:a}=this,o=this.crashed<0?12:9;for(let s=0;s<5;s++){let c=er[s]*a;for(let n=0;n<o;n++)e[n]+=c*t[n];if(s===4)break;this.accelerations();let l=tr[s]*a;for(let e=0;e<9;e++)this.dissipated-=r[e/3|0]*i[e]*l*(t[e]+.5*l*n[e]);for(let e=0;e<o;e++)t[e]+=l*n[e]}if(this.steps++,this.crashed<0)for(let e=0;e<3;e++)this.sunDistance(e)<ar*ur(r[e])&&(this.crashed=e)}sunDistance(e){let{x:t}=this,n=e*3;return Math.hypot(t[n]-t[9],t[n+1]-t[10],t[n+2]-t[11])}kinetic(){let{v:e,m:t}=this;return[0,1,2].reduce((n,r)=>n+.5*t[r]*(e[r*3]**2+e[r*3+1]**2+e[r*3+2]**2),0)}energy(){let{x:e,m:t,M:n,p:r}=this,i=this.kinetic();for(let n=0;n<3;n++){let a=n*3;for(let o=n+1;o<3;o++){let s=o*3;i-=t[n]*t[o]/Math.hypot(e[s]-e[a],e[s+1]-e[a+1],e[s+2]-e[a+2],r.soft)}}if(r.contain)for(let[e,a]of this.radii().entries())a>r.containR&&(i+=.5*t[e]*r.containK*n*(a-r.containR)**2);return i}drift(){return(this.energy()+this.dissipated-this.E0)/this.scale}radii(){let e=this.centerOfMass(),{x:t}=this;return[0,3,6].map(n=>Math.hypot(t[n]-e[0],t[n+1]-e[1],t[n+2]-e[2]))}ejected(){if(this.crashed>=0)return!1;let{x:e,v:t,m:n,M:r}=this,i=this.centerOfMass(),a=0,o=0,s=0,c=0;for(let c=0;c<3;c++){let l=e[9+c]-i[c],u=t[9+c]-(n[0]*t[c]+n[1]*t[3+c]+n[2]*t[6+c])/r;a+=l*l,o+=u*u,s+=l*u}for(let e=0;e<3;e++)c-=n[e]/this.sunDistance(e);return a>9&&s>0&&.5*o+c>0}},cr=7400,lr=[1e3,4e4],ur=e=>nr*e**.8,dr=(e,t)=>e**1.6*(t/cr)**4;function fr(e){let t=Math.min(Math.max(e,lr[0]),lr[1])/100;return[t<=66?255:329.698727446*(t-60)**-.1332047592,t<=66?99.4708025861*Math.log(t)-161.1195681661:288.1221695283*(t-60)**-.0755148492,t>=66?255:t<=19?0:138.5177312231*Math.log(t-10)-305.0447927307].map(e=>{let t=Math.min(Math.max(e/255,0),1);return t<=.04045?t/12.92:((t+.055)/1.055)**2.4})}var pr=[5400,3900,8e3];function rn(e,t,n,r,i,a){let o=Math.sqrt(n[r]/i),s=Math.cos(a),c=Math.sin(a),[l,u,d]=e[r],[f,p,m]=t[r];return{p:[l+i*s,u+i*c,d],v:[f-o*c,p+o*s,m]}}function hr(e=Math.random){let t=(t,n)=>t+(n-t)*e();for(;;){let n=[0,1,2].map(()=>t(.7,1.4)),r=n[0]+n[1]+n[2],i=t(0,2*Math.PI),a=[0,1,2].map(e=>{let n=t(.7,1.1),r=i+e*2*Math.PI/3+t(-.4,.4);return[n*Math.cos(r),n*Math.sin(r),t(-.25,.25)]}),o=t(.5,.9),s=a.map(([e,n])=>[-o*n+t(-.25,.25),o*e+t(-.25,.25),t(-.1,.1)]);for(let e of[a,s])for(let t=0;t<3;t++){let i=e.reduce((e,r,i)=>e+n[i]*r[t],0)/r;e.forEach(e=>{e[t]-=i})}let c=[[0,1],[1,2],[0,2]].map(([e,t])=>Math.hypot(...a[e].map((e,n)=>e-a[t][n]))),l=rn(a,s,n,Math.floor(e()*3),.2*Math.min(...c),t(0,2*Math.PI)),u={mass:n,temp:n.map(()=>Math.round(t(35,100))*100),pos:[...a,l.p],vel:[...s,l.v]};if(Math.min(...c)>.6&&new sr(u).E0<-.5)return u}}var gr=[`太陽 A`,`太陽 B`,`太陽 C`,`三體星`],_r={pos:10,vel:30,mass:10},ei={pos:`位置`,vel:`速度`},ti={containR:[`收束半徑`,.5,20],containK:[`收束強度`,0,10],containDamp:[`收束阻尼`,0,5]},ni=e=>String(e).trim()===``?NaN:Number(e),ri=Math.PI/180,ii=.3,ai=2.6*ri*30,oi=2.6*ri,si=7,ci=3,li=60,ui=(e,t,n)=>Math.min(Math.max(e,t),n),di=(e,t,n)=>e<=t?0:e>=n?1:(e=(e-t)/(n-t))*e*(3-2*e),fi=(e,t)=>e[0]*t[0]+e[1]*t[1]+e[2]*t[2],pi=(e,t)=>[e[1]*t[2]-e[2]*t[1],e[2]*t[0]-e[0]*t[2],e[0]*t[1]-e[1]*t[0]],mi=.075;function hi({axis:e,e1:t,e2:n,omega:r,lat:i},a){let o=Math.cos(r*a),s=Math.sin(r*a),c=Math.cos(i),l=Math.sin(i),u=[0,1,2].map(e=>o*t[e]+s*n[e]),d=u.map((t,n)=>c*t+l*e[n]),f=pi(e,u);return{east:f,up:d,north:pi(d,f)}}var gi=class{constructor(e){this.ref=e,this.sun=[[0,1,0],[0,1,0],[0,1,0]];for(let e of[`el`,`ang`,`flux`,`energy`])this[e]=[0,0,0]}reset(e,t,n,r,i=null){if(this.stars=e,this.evaluate(t,n,r),i)this.heat=10**i.temp*this.ref.groundRef;else{this.heat=0;for(let e=0;e<48;e++){let{up:t}=hi(this.ref.observer,r+e/48*2*Math.PI/this.ref.observer.omega);for(let e=0;e<3;e++)this.heat+=this.flux[e]*Math.max(fi(this.dir[e],t),0)/48}}this.stepDensity=this.density,this.ev=i?.ev??this.rawEv,this.dark=i?.dark??this.rawDark}evaluate(e,t,n){let{observer:r,lumRef:i,sunGain:a}=this.ref,{gain:o,radius:s}=this.stars,{east:c,up:l,north:u}=hi(r,n);this.t=n,this.dir=[],this.ground=0,this.density=r.omega;let d=0;for(let n=0;n<3;n++){let i=[0,1,2].map(t=>e[n*3+t]-e[9+t]),f=[0,1,2].map(e=>t[n*3+e]-t[9+e]),p=Math.sqrt(fi(i,i)),m=this.dir[n]=i.map(e=>e/p),h=fi(f,m),g=ui(fi(m,l),-1,1);this.sun[n][0]=fi(m,c),this.sun[n][1]=g,this.sun[n][2]=-fi(m,u);let _=this.el[n]=Math.asin(g)/ri,v=Math.min(s[n]/p,1),y=this.ang[n]=Math.asin(v),b=this.flux[n]=o[n]/(p*p);this.energy[n]=a*Math.min(b,li)*di(_,-1.5,2),this.ground+=b*Math.max(g,0),d+=Math.min(b/.3,1)*di(_,-18,3);let ee=pi(r.axis,m),x=Math.hypot(...[0,1,2].map(e=>(f[e]-h*m[e])/p-r.omega*ee[e])),te=4*v/Math.sqrt(Math.max(1-v*v,1e-6))*Math.abs(h)/p;this.density=Math.max(this.density,di(_+y/ri,-8,2)*Math.max(x,te))}this.night=ui(1-d,0,1),this.rawEv=ui(-.5*Math.log2(function(e,t){let n=.001;for(let r=0;r<3;r++)n+=e[r]*Math.max(Math.sin(t[r]*ri),0)+.25*Math.min(e[r],20)*di(t[r],-10,3);return n}(this.flux,this.el)/i),-2.5,3),this.rawDark=function(e,t,n,r){let i=Math.asin(Math.max(...e.map(e=>e[1])))*(180/Math.PI),a=(t[0]+t[1]+t[2])/r;return Math.max(n,1-di(i,-3,0))*ui(1-a/mi,0,1)}(this.sun,this.energy,this.night,a)}get temp(){return Math.log10(Math.max(this.heat,1e-4)/this.ref.groundRef)}step(e,t,n,r){this.evaluate(e,t,n),this.stepDensity=this.density;let i=this.density*r,a=i/oi;return this.heat+=(this.ground-this.heat)*r/ii,this.ev+=(this.rawEv-this.ev)*(1-Math.exp(-a/si)),this.dark+=(this.rawDark-this.dark)*(1-Math.exp(-a/ci)),i}settle(e,t,n,r){let i=r/this.stepDensity;this.evaluate(e.map((e,n)=>e+t[n]*i),t,n+i)}fill(e){for(let t=0;t<3;t++)e.sunDir[t].set(...this.sun[t]),e.ang[t]=this.ang[t],e.flux[t]=this.flux[t],e.energy[t]=this.energy[t];for(let t of[`t`,`temp`,`ev`,`night`,`dark`])e[t]=this[t];return e}},_i=18*ri,ea=class{constructor(){this.best=-1,this.framed=-1,this.yaw=null,this.pitch=_i,this.age=0}update(e,t,n=!1){let r=t=>t<0?0:Math.min(e.flux[t],li)*di(e.el[t]+e.ang[t]/ri,-6,0),i=0;for(let e=1;e<3;e++)r(e)>r(i)&&(i=e);(!(r(this.best)>0)||r(i)>1.2*r(this.best))&&(this.best=r(i)>0?i:-1);let a=e.sun[this.best],o=a?Math.atan2(a[0],-a[2]):Math.PI/2;this.age+=t;let s=this.yaw===null?1/0:Math.abs(Math.atan2(Math.sin(o-this.yaw),Math.cos(o-this.yaw)));!n&&s<1/0&&(this.age<6||this.best===this.framed&&s<=35*ri)||(this.yaw=o,this.framed=this.best,this.age=0)}};async function ta(e,t){let n=await fetch(e);if(!n.ok)throw Error(`載入失敗（HTTP ${n.status}）：${e}`);let r=await n.arrayBuffer();if(r.byteLength!==t)throw Error(`${e} 大小不符：${r.byteLength} ≠ ${t} 位元組，請重新匯出或複製`);return r}var na=q.degToRad(5),ra=Math.asin(.02);new J,new b;var ia={type:`change`},aa={type:`start`},oa={type:`end`},sa=new t,ca=new e,la=Math.cos(70*q.DEG2RAD),Y=new J,ua=2*Math.PI,X={NONE:-1,ROTATE:0,DOLLY:1,PAN:2,TOUCH_ROTATE:3,TOUCH_PAN:4,TOUCH_DOLLY_PAN:5,TOUCH_DOLLY_ROTATE:6},da=1e-6,fa=class extends an{constructor(e,t=null){super(e,t),this.state=X.NONE,this.target=new J,this.cursor=new J,this.minDistance=0,this.maxDistance=1/0,this.minZoom=0,this.maxZoom=1/0,this.minTargetRadius=0,this.maxTargetRadius=1/0,this.minPolarAngle=0,this.maxPolarAngle=Math.PI,this.minAzimuthAngle=-1/0,this.maxAzimuthAngle=1/0,this.enableDamping=!1,this.dampingFactor=.05,this.enableZoom=!0,this.zoomSpeed=1,this.enableRotate=!0,this.rotateSpeed=1,this.keyRotateSpeed=1,this.enablePan=!0,this.panSpeed=1,this.screenSpacePanning=!0,this.keyPanSpeed=7,this.zoomToCursor=!1,this.autoRotate=!1,this.autoRotateSpeed=2,this.keys={LEFT:`ArrowLeft`,UP:`ArrowUp`,RIGHT:`ArrowRight`,BOTTOM:`ArrowDown`},this.mouseButtons={LEFT:ge.ROTATE,MIDDLE:ge.DOLLY,RIGHT:ge.PAN},this.touches={ONE:_t.ROTATE,TWO:_t.DOLLY_PAN},this.target0=this.target.clone(),this.position0=this.object.position.clone(),this.zoom0=this.object.zoom,this._cursorStyle=``,this._domElementKeyEvents=null,this._lastPosition=new J,this._lastQuaternion=new b,this._lastTargetPosition=new J,this._quat=new b().setFromUnitVectors(e.up,new J(0,1,0)),this._quatInverse=this._quat.clone().invert(),this._spherical=new ae,this._sphericalDelta=new ae,this._scale=1,this._panOffset=new J,this._rotateStart=new W,this._rotateEnd=new W,this._rotateDelta=new W,this._panStart=new W,this._panEnd=new W,this._panDelta=new W,this._dollyStart=new W,this._dollyEnd=new W,this._dollyDelta=new W,this._dollyDirection=new J,this._mouse=new W,this._performCursorZoom=!1,this._pointers=[],this._pointerPositions={},this._controlActive=!1,this._onPointerMove=ma.bind(this),this._onPointerDown=pa.bind(this),this._onPointerUp=ha.bind(this),this._onContextMenu=io.bind(this),this._onMouseWheel=eo.bind(this),this._onKeyDown=to.bind(this),this._onTouchStart=no.bind(this),this._onTouchMove=ro.bind(this),this._onMouseDown=ga.bind(this),this._onMouseMove=_a.bind(this),this._interceptControlDown=ao.bind(this),this._interceptControlUp=oo.bind(this),this.domElement!==null&&this.connect(this.domElement),this.update()}set cursorStyle(e){this._cursorStyle=e,e===`grab`?this.domElement.style.cursor=`grab`:this.domElement.style.cursor=``}get cursorStyle(){return this._cursorStyle}connect(e){super.connect(e),this.domElement.addEventListener(`pointerdown`,this._onPointerDown),this.domElement.addEventListener(`pointercancel`,this._onPointerUp),this.domElement.addEventListener(`contextmenu`,this._onContextMenu),this.domElement.addEventListener(`wheel`,this._onMouseWheel,{passive:!1}),this.domElement.ownerDocument.addEventListener(`keydown`,this._interceptControlDown,{passive:!0,capture:!0}),this.domElement.style.touchAction=`none`}disconnect(){this.state=X.NONE,this.domElement.removeEventListener(`pointerdown`,this._onPointerDown),this.domElement.ownerDocument.removeEventListener(`pointermove`,this._onPointerMove),this.domElement.ownerDocument.removeEventListener(`pointerup`,this._onPointerUp),this.domElement.removeEventListener(`pointercancel`,this._onPointerUp),this.domElement.removeEventListener(`wheel`,this._onMouseWheel),this.domElement.removeEventListener(`contextmenu`,this._onContextMenu),this.stopListenToKeyEvents(),this.domElement.ownerDocument.removeEventListener(`keydown`,this._interceptControlDown,{capture:!0}),this.domElement.ownerDocument.removeEventListener(`keyup`,this._interceptControlUp,{capture:!0}),this._controlActive=!1,this._pointers.length=0,this._pointerPositions={},this.domElement.style.touchAction=``,this._cursorStyle===`grab`&&(this.domElement.style.cursor=``)}dispose(){this.disconnect()}getPolarAngle(){return this._spherical.phi}getAzimuthalAngle(){return this._spherical.theta}getDistance(){return this.object.position.distanceTo(this.target)}listenToKeyEvents(e){e.addEventListener(`keydown`,this._onKeyDown),this._domElementKeyEvents=e}stopListenToKeyEvents(){this._domElementKeyEvents!==null&&(this._domElementKeyEvents.removeEventListener(`keydown`,this._onKeyDown),this._domElementKeyEvents=null)}saveState(){this.target0.copy(this.target),this.position0.copy(this.object.position),this.zoom0=this.object.zoom}reset(){this.target.copy(this.target0),this.object.position.copy(this.position0),this.object.zoom=this.zoom0,this._sphericalDelta.set(0,0,0),this._panOffset.set(0,0,0),this.object.updateProjectionMatrix(),this.dispatchEvent(ia),this.update(),this.state=X.NONE}pan(e,t){this._pan(e,t),this.update()}dollyIn(e){this._dollyIn(e),this.update()}dollyOut(e){this._dollyOut(e),this.update()}rotateLeft(e){this._rotateLeft(e),this.update()}rotateUp(e){this._rotateUp(e),this.update()}update(e=null){let t=this.object.position;Y.copy(t).sub(this.target),Y.applyQuaternion(this._quat),this._spherical.setFromVector3(Y),this.autoRotate&&this.state===X.NONE&&this._rotateLeft(this._getAutoRotationAngle(e)),this.enableDamping?(this._spherical.theta+=this._sphericalDelta.theta*this.dampingFactor,this._spherical.phi+=this._sphericalDelta.phi*this.dampingFactor):(this._spherical.theta+=this._sphericalDelta.theta,this._spherical.phi+=this._sphericalDelta.phi);let n=this.minAzimuthAngle,r=this.maxAzimuthAngle;isFinite(n)&&isFinite(r)&&(n<-Math.PI?n+=ua:n>Math.PI&&(n-=ua),r<-Math.PI?r+=ua:r>Math.PI&&(r-=ua),n<=r?this._spherical.theta=Math.max(n,Math.min(r,this._spherical.theta)):this._spherical.theta=this._spherical.theta>(n+r)/2?Math.max(n,this._spherical.theta):Math.min(r,this._spherical.theta)),this._spherical.phi=Math.max(this.minPolarAngle,Math.min(this.maxPolarAngle,this._spherical.phi)),this._spherical.makeSafe(),this.enableDamping===!0?this.target.addScaledVector(this._panOffset,this.dampingFactor):this.target.add(this._panOffset),this.target.sub(this.cursor),this.target.clampLength(this.minTargetRadius,this.maxTargetRadius),this.target.add(this.cursor);let i=!1;if(this.zoomToCursor&&this._performCursorZoom||this.object.isOrthographicCamera)this._spherical.radius=this._clampDistance(this._spherical.radius);else{let e=this._spherical.radius;this._spherical.radius=this._clampDistance(this._spherical.radius*this._scale),i=e!=this._spherical.radius}if(Y.setFromSpherical(this._spherical),Y.applyQuaternion(this._quatInverse),t.copy(this.target).add(Y),this.object.lookAt(this.target),this.enableDamping===!0?(this._sphericalDelta.theta*=1-this.dampingFactor,this._sphericalDelta.phi*=1-this.dampingFactor,this._panOffset.multiplyScalar(1-this.dampingFactor)):(this._sphericalDelta.set(0,0,0),this._panOffset.set(0,0,0)),this.zoomToCursor&&this._performCursorZoom){let e=null;if(this.object.isPerspectiveCamera){let t=Y.length();e=this._clampDistance(t*this._scale);let n=t-e;this.object.position.addScaledVector(this._dollyDirection,n),this.object.updateMatrixWorld(),i=!!n}else if(this.object.isOrthographicCamera){let t=new J(this._mouse.x,this._mouse.y,0);t.unproject(this.object);let n=this.object.zoom;this.object.zoom=Math.max(this.minZoom,Math.min(this.maxZoom,this.object.zoom/this._scale)),this.object.updateProjectionMatrix(),i=n!==this.object.zoom;let r=new J(this._mouse.x,this._mouse.y,0);r.unproject(this.object),this.object.position.sub(r).add(t),this.object.updateMatrixWorld(),e=Y.length()}else console.warn(`WARNING: OrbitControls.js encountered an unknown camera type - zoom to cursor disabled.`),this.zoomToCursor=!1;e!==null&&(this.screenSpacePanning?this.target.set(0,0,-1).transformDirection(this.object.matrix).multiplyScalar(e).add(this.object.position):(sa.origin.copy(this.object.position),sa.direction.set(0,0,-1).transformDirection(this.object.matrix),Math.abs(this.object.up.dot(sa.direction))<la?this.object.lookAt(this.target):(ca.setFromNormalAndCoplanarPoint(this.object.up,this.target),sa.intersectPlane(ca,this.target))))}else if(this.object.isOrthographicCamera){let e=this.object.zoom;this.object.zoom=Math.max(this.minZoom,Math.min(this.maxZoom,this.object.zoom/this._scale)),e!==this.object.zoom&&(this.object.updateProjectionMatrix(),i=!0)}return this._scale=1,this._performCursorZoom=!1,i||this._lastPosition.distanceToSquared(this.object.position)>da||8*(1-this._lastQuaternion.dot(this.object.quaternion))>da||this._lastTargetPosition.distanceToSquared(this.target)>da?(this.dispatchEvent(ia),this._lastPosition.copy(this.object.position),this._lastQuaternion.copy(this.object.quaternion),this._lastTargetPosition.copy(this.target),!0):!1}_getAutoRotationAngle(e){return e===null?ua/60/60*this.autoRotateSpeed:ua/60*this.autoRotateSpeed*e}_getZoomScale(e){let t=Math.abs(e*.01);return .95**(this.zoomSpeed*t)}_rotateLeft(e){this._sphericalDelta.theta-=e}_rotateUp(e){this._sphericalDelta.phi-=e}_panLeft(e,t){Y.setFromMatrixColumn(t,0),Y.multiplyScalar(-e),this._panOffset.add(Y)}_panUp(e,t){this.screenSpacePanning===!0?Y.setFromMatrixColumn(t,1):(Y.setFromMatrixColumn(t,0),Y.crossVectors(this.object.up,Y)),Y.multiplyScalar(e),this._panOffset.add(Y)}_pan(e,t){let n=this.domElement;if(this.object.isPerspectiveCamera){let r=this.object.position;Y.copy(r).sub(this.target);let i=Y.length();i*=Math.tan(this.object.fov/2*Math.PI/180),this._panLeft(2*e*i/n.clientHeight,this.object.matrix),this._panUp(2*t*i/n.clientHeight,this.object.matrix)}else this.object.isOrthographicCamera?(this._panLeft(e*(this.object.right-this.object.left)/this.object.zoom/n.clientWidth,this.object.matrix),this._panUp(t*(this.object.top-this.object.bottom)/this.object.zoom/n.clientHeight,this.object.matrix)):(console.warn(`WARNING: OrbitControls.js encountered an unknown camera type - pan disabled.`),this.enablePan=!1)}_dollyOut(e){this.object.isPerspectiveCamera||this.object.isOrthographicCamera?this._scale/=e:(console.warn(`WARNING: OrbitControls.js encountered an unknown camera type - dolly/zoom disabled.`),this.enableZoom=!1)}_dollyIn(e){this.object.isPerspectiveCamera||this.object.isOrthographicCamera?this._scale*=e:(console.warn(`WARNING: OrbitControls.js encountered an unknown camera type - dolly/zoom disabled.`),this.enableZoom=!1)}_updateZoomParameters(e,t){if(!this.zoomToCursor)return;this._performCursorZoom=!0;let n=this.domElement.getBoundingClientRect(),r=e-n.left,i=t-n.top,a=n.width,o=n.height;this._mouse.x=r/a*2-1,this._mouse.y=-(i/o)*2+1,this._dollyDirection.set(this._mouse.x,this._mouse.y,1).unproject(this.object).sub(this.object.position).normalize()}_clampDistance(e){return Math.max(this.minDistance,Math.min(this.maxDistance,e))}_handleMouseDownRotate(e){this._rotateStart.set(e.clientX,e.clientY)}_handleMouseDownDolly(e){this._updateZoomParameters(e.clientX,e.clientY),this._dollyStart.set(e.clientX,e.clientY)}_handleMouseDownPan(e){this._panStart.set(e.clientX,e.clientY)}_handleMouseMoveRotate(e){this._rotateEnd.set(e.clientX,e.clientY),this._rotateDelta.subVectors(this._rotateEnd,this._rotateStart).multiplyScalar(this.rotateSpeed);let t=this.domElement;this._rotateLeft(ua*this._rotateDelta.x/t.clientHeight),this._rotateUp(ua*this._rotateDelta.y/t.clientHeight),this._rotateStart.copy(this._rotateEnd),this.update()}_handleMouseMoveDolly(e){this._dollyEnd.set(e.clientX,e.clientY),this._dollyDelta.subVectors(this._dollyEnd,this._dollyStart),this._dollyDelta.y>0?this._dollyOut(this._getZoomScale(this._dollyDelta.y)):this._dollyDelta.y<0&&this._dollyIn(this._getZoomScale(this._dollyDelta.y)),this._dollyStart.copy(this._dollyEnd),this.zoomToCursor&&(this._performCursorZoom=!0,this._dollyDirection.set(this._mouse.x,this._mouse.y,1).unproject(this.object).sub(this.object.position).normalize()),this.update()}_handleMouseMovePan(e){this._panEnd.set(e.clientX,e.clientY),this._panDelta.subVectors(this._panEnd,this._panStart).multiplyScalar(this.panSpeed),this._pan(this._panDelta.x,this._panDelta.y),this._panStart.copy(this._panEnd),this.update()}_handleMouseWheel(e){this._updateZoomParameters(e.clientX,e.clientY),e.deltaY<0?this._dollyIn(this._getZoomScale(e.deltaY)):e.deltaY>0&&this._dollyOut(this._getZoomScale(e.deltaY)),this.update()}_handleKeyDown(e){let t=!1;switch(e.code){case this.keys.UP:e.ctrlKey||e.metaKey||e.shiftKey?this.enableRotate&&this._rotateUp(ua*this.keyRotateSpeed/this.domElement.clientHeight):this.enablePan&&this._pan(0,this.keyPanSpeed),t=!0;break;case this.keys.BOTTOM:e.ctrlKey||e.metaKey||e.shiftKey?this.enableRotate&&this._rotateUp(-ua*this.keyRotateSpeed/this.domElement.clientHeight):this.enablePan&&this._pan(0,-this.keyPanSpeed),t=!0;break;case this.keys.LEFT:e.ctrlKey||e.metaKey||e.shiftKey?this.enableRotate&&this._rotateLeft(ua*this.keyRotateSpeed/this.domElement.clientHeight):this.enablePan&&this._pan(this.keyPanSpeed,0),t=!0;break;case this.keys.RIGHT:e.ctrlKey||e.metaKey||e.shiftKey?this.enableRotate&&this._rotateLeft(-ua*this.keyRotateSpeed/this.domElement.clientHeight):this.enablePan&&this._pan(-this.keyPanSpeed,0),t=!0}t&&(e.preventDefault(),this.update())}_handleTouchStartRotate(e){if(this._pointers.length===1)this._rotateStart.set(e.pageX,e.pageY);else{let t=this._getSecondPointerPosition(e),n=.5*(e.pageX+t.x),r=.5*(e.pageY+t.y);this._rotateStart.set(n,r)}}_handleTouchStartPan(e){if(this._pointers.length===1)this._panStart.set(e.pageX,e.pageY);else{let t=this._getSecondPointerPosition(e),n=.5*(e.pageX+t.x),r=.5*(e.pageY+t.y);this._panStart.set(n,r)}}_handleTouchStartDolly(e){let t=this._getSecondPointerPosition(e),n=e.pageX-t.x,r=e.pageY-t.y,i=Math.sqrt(n*n+r*r);this._dollyStart.set(0,i)}_handleTouchStartDollyPan(e){this.enableZoom&&this._handleTouchStartDolly(e),this.enablePan&&this._handleTouchStartPan(e)}_handleTouchStartDollyRotate(e){this.enableZoom&&this._handleTouchStartDolly(e),this.enableRotate&&this._handleTouchStartRotate(e)}_handleTouchMoveRotate(e){if(this._pointers.length==1)this._rotateEnd.set(e.pageX,e.pageY);else{let t=this._getSecondPointerPosition(e),n=.5*(e.pageX+t.x),r=.5*(e.pageY+t.y);this._rotateEnd.set(n,r)}this._rotateDelta.subVectors(this._rotateEnd,this._rotateStart).multiplyScalar(this.rotateSpeed);let t=this.domElement;this._rotateLeft(ua*this._rotateDelta.x/t.clientHeight),this._rotateUp(ua*this._rotateDelta.y/t.clientHeight),this._rotateStart.copy(this._rotateEnd)}_handleTouchMovePan(e){if(this._pointers.length===1)this._panEnd.set(e.pageX,e.pageY);else{let t=this._getSecondPointerPosition(e),n=.5*(e.pageX+t.x),r=.5*(e.pageY+t.y);this._panEnd.set(n,r)}this._panDelta.subVectors(this._panEnd,this._panStart).multiplyScalar(this.panSpeed),this._pan(this._panDelta.x,this._panDelta.y),this._panStart.copy(this._panEnd)}_handleTouchMoveDolly(e){let t=this._getSecondPointerPosition(e),n=e.pageX-t.x,r=e.pageY-t.y,i=Math.sqrt(n*n+r*r);this._dollyEnd.set(0,i),this._dollyDelta.set(0,(this._dollyEnd.y/this._dollyStart.y)**+this.zoomSpeed),this._dollyOut(this._dollyDelta.y),this._dollyStart.copy(this._dollyEnd);let a=(e.pageX+t.x)*.5,o=(e.pageY+t.y)*.5;this._updateZoomParameters(a,o)}_handleTouchMoveDollyPan(e){this.enableZoom&&this._handleTouchMoveDolly(e),this.enablePan&&this._handleTouchMovePan(e)}_handleTouchMoveDollyRotate(e){this.enableZoom&&this._handleTouchMoveDolly(e),this.enableRotate&&this._handleTouchMoveRotate(e)}_addPointer(e){this._pointers.push(e.pointerId)}_removePointer(e){delete this._pointerPositions[e.pointerId];for(let t=0;t<this._pointers.length;t++)if(this._pointers[t]==e.pointerId){this._pointers.splice(t,1);return}}_isTrackingPointer(e){for(let t=0;t<this._pointers.length;t++)if(this._pointers[t]==e.pointerId)return!0;return!1}_trackPointer(e){let t=this._pointerPositions[e.pointerId];t===void 0&&(t=new W,this._pointerPositions[e.pointerId]=t),t.set(e.pageX,e.pageY)}_getSecondPointerPosition(e){let t=e.pointerId===this._pointers[0]?this._pointers[1]:this._pointers[0];return this._pointerPositions[t]}_customWheelEvent(e){let t=e.deltaMode,n={clientX:e.clientX,clientY:e.clientY,deltaY:e.deltaY};switch(t){case 1:n.deltaY*=16;break;case 2:n.deltaY*=100}return e.ctrlKey&&!this._controlActive&&(n.deltaY*=10),n}};function pa(e){this.enabled!==!1&&(this._pointers.length===0&&(this.domElement.setPointerCapture(e.pointerId),this.domElement.ownerDocument.addEventListener(`pointermove`,this._onPointerMove),this.domElement.ownerDocument.addEventListener(`pointerup`,this._onPointerUp)),this._isTrackingPointer(e)||(this._addPointer(e),e.pointerType===`touch`?this._onTouchStart(e):this._onMouseDown(e),this._cursorStyle===`grab`&&(this.domElement.style.cursor=`grabbing`)))}function ma(e){this.enabled!==!1&&(e.pointerType===`touch`?this._onTouchMove(e):this._onMouseMove(e))}function ha(e){switch(this._removePointer(e),this._pointers.length){case 0:this.domElement.releasePointerCapture(e.pointerId),this.domElement.ownerDocument.removeEventListener(`pointermove`,this._onPointerMove),this.domElement.ownerDocument.removeEventListener(`pointerup`,this._onPointerUp),this.dispatchEvent(oa),this.state=X.NONE,this._cursorStyle===`grab`&&(this.domElement.style.cursor=`grab`);break;case 1:let t=this._pointers[0],n=this._pointerPositions[t];this._onTouchStart({pointerId:t,pageX:n.x,pageY:n.y})}}function ga(e){let t;switch(e.button){case 0:t=this.mouseButtons.LEFT;break;case 1:t=this.mouseButtons.MIDDLE;break;case 2:t=this.mouseButtons.RIGHT;break;default:t=-1}switch(t){case ge.DOLLY:if(this.enableZoom===!1)return;this._handleMouseDownDolly(e),this.state=X.DOLLY;break;case ge.ROTATE:if(e.ctrlKey||e.metaKey||e.shiftKey){if(this.enablePan===!1)return;this._handleMouseDownPan(e),this.state=X.PAN}else{if(this.enableRotate===!1)return;this._handleMouseDownRotate(e),this.state=X.ROTATE}break;case ge.PAN:if(e.ctrlKey||e.metaKey||e.shiftKey){if(this.enableRotate===!1)return;this._handleMouseDownRotate(e),this.state=X.ROTATE}else{if(this.enablePan===!1)return;this._handleMouseDownPan(e),this.state=X.PAN}break;default:this.state=X.NONE}this.state!==X.NONE&&this.dispatchEvent(aa)}function _a(e){switch(this.state){case X.ROTATE:if(this.enableRotate===!1)return;this._handleMouseMoveRotate(e);break;case X.DOLLY:if(this.enableZoom===!1)return;this._handleMouseMoveDolly(e);break;case X.PAN:if(this.enablePan===!1)return;this._handleMouseMovePan(e)}}function eo(e){this.enabled!==!1&&this.enableZoom!==!1&&this.state===X.NONE&&(e.preventDefault(),this.dispatchEvent(aa),this._handleMouseWheel(this._customWheelEvent(e)),this.dispatchEvent(oa))}function to(e){this.enabled!==!1&&this._handleKeyDown(e)}function no(e){switch(this._trackPointer(e),this._pointers.length){case 1:switch(this.touches.ONE){case _t.ROTATE:if(this.enableRotate===!1){this.state=X.NONE;break}this._handleTouchStartRotate(e),this.state=X.TOUCH_ROTATE;break;case _t.PAN:if(this.enablePan===!1){this.state=X.NONE;break}this._handleTouchStartPan(e),this.state=X.TOUCH_PAN;break;default:this.state=X.NONE}break;case 2:switch(this.touches.TWO){case _t.DOLLY_PAN:if(this.enableZoom===!1&&this.enablePan===!1)return;this._handleTouchStartDollyPan(e),this.state=X.TOUCH_DOLLY_PAN;break;case _t.DOLLY_ROTATE:if(this.enableZoom===!1&&this.enableRotate===!1)return;this._handleTouchStartDollyRotate(e),this.state=X.TOUCH_DOLLY_ROTATE;break;default:this.state=X.NONE}break;default:this.state=X.NONE}this.state!==X.NONE&&this.dispatchEvent(aa)}function ro(e){switch(this._trackPointer(e),this.state){case X.TOUCH_ROTATE:if(this.enableRotate===!1)return;this._handleTouchMoveRotate(e),this.update();break;case X.TOUCH_PAN:if(this.enablePan===!1)return;this._handleTouchMovePan(e),this.update();break;case X.TOUCH_DOLLY_PAN:if(this.enableZoom===!1&&this.enablePan===!1)return;this._handleTouchMoveDollyPan(e),this.update();break;case X.TOUCH_DOLLY_ROTATE:if(this.enableZoom===!1&&this.enableRotate===!1)return;this._handleTouchMoveDollyRotate(e),this.update();break;default:this.state=X.NONE}}function io(e){this.enabled!==!1&&e.preventDefault()}function ao(e){e.key===`Control`&&(this._controlActive=!0,this.domElement.ownerDocument.addEventListener(`keyup`,this._interceptControlUp,{passive:!0,capture:!0}))}function oo(e){e.key===`Control`&&(this._controlActive=!1,this.domElement.ownerDocument.removeEventListener(`keyup`,this._interceptControlUp,{passive:!0,capture:!0}))}var so=class{constructor(){this.isPass=!0,this.enabled=!0,this.needsSwap=!0,this.clear=!1,this.renderToScreen=!1}setSize(){}render(){console.error(`THREE.Pass: .render() must be implemented in derived pass.`)}dispose(){}},co=new re(-1,1,1,-1,0,1),lo=new class extends lt{constructor(){super(),this.setAttribute(`position`,new f([-1,3,0,-1,-1,0,3,-1,0],3)),this.setAttribute(`uv`,new f([0,2,0,0,2,0],2))}},uo=class{constructor(e){this._mesh=new M(lo,e)}dispose(){this._mesh.geometry.dispose()}render(e){e.render(this._mesh,co)}get material(){return this._mesh.material}set material(e){this._mesh.material=e}},fo={name:`CopyShader`,uniforms:{tDiffuse:{value:null},opacity:{value:1}},vertexShader:`

		varying vec2 vUv;

		void main() {

			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,fragmentShader:`

		uniform float opacity;

		uniform sampler2D tDiffuse;

		varying vec2 vUv;

		void main() {

			vec4 texel = texture2D( tDiffuse, vUv );
			gl_FragColor = opacity * texel;


		}`},po=class extends so{constructor(e,t=`tDiffuse`){super(),this.textureID=t,this.uniforms=null,this.material=null,e instanceof S?(this.uniforms=e.uniforms,this.material=e):e&&(this.uniforms=_e.clone(e.uniforms),this.material=new S({name:e.name===void 0?`unspecified`:e.name,defines:Object.assign({},e.defines),uniforms:this.uniforms,vertexShader:e.vertexShader,fragmentShader:e.fragmentShader})),this._fsQuad=new uo(this.material)}render(e,t,n){this.uniforms[this.textureID]&&(this.uniforms[this.textureID].value=n.texture),this._fsQuad.material=this.material,this.renderToScreen?e.setRenderTarget(null):(e.setRenderTarget(t),this.clear&&e.clear(e.autoClearColor,e.autoClearDepth,e.autoClearStencil)),this._fsQuad.render(e)}dispose(){this.material.dispose(),this._fsQuad.dispose()}},mo=class extends so{constructor(e,t){super(),this.scene=e,this.camera=t,this.clear=!0,this.needsSwap=!1,this.inverse=!1}render(e,t,n){let r=e.getContext(),i=e.state,a,o;i.buffers.color.setMask(!1),i.buffers.depth.setMask(!1),i.buffers.color.setLocked(!0),i.buffers.depth.setLocked(!0),this.inverse?(a=0,o=1):(a=1,o=0),i.buffers.stencil.setTest(!0),i.buffers.stencil.setOp(r.REPLACE,r.REPLACE,r.REPLACE),i.buffers.stencil.setFunc(r.ALWAYS,a,0xffffffff),i.buffers.stencil.setClear(o),i.buffers.stencil.setLocked(!0),e.setRenderTarget(n),this.clear&&e.clear(),e.render(this.scene,this.camera),e.setRenderTarget(t),this.clear&&e.clear(),e.render(this.scene,this.camera),i.buffers.color.setLocked(!1),i.buffers.depth.setLocked(!1),i.buffers.color.setMask(!0),i.buffers.depth.setMask(!0),i.buffers.stencil.setLocked(!1),i.buffers.stencil.setFunc(r.EQUAL,1,0xffffffff),i.buffers.stencil.setOp(r.KEEP,r.KEEP,r.KEEP),i.buffers.stencil.setLocked(!0)}},ho=class extends so{constructor(){super(),this.needsSwap=!1}render(e){e.state.buffers.stencil.setLocked(!1),e.state.buffers.stencil.setTest(!1)}},go=class{constructor(e,t){if(this.renderer=e,this._pixelRatio=e.getPixelRatio(),t===void 0){let n=e.getSize(new W);this._width=n.width,this._height=n.height,t=new mr(this._width*this._pixelRatio,this._height*this._pixelRatio,{type:V}),t.texture.name=`EffectComposer.rt1`}else this._width=t.width,this._height=t.height;this.renderTarget1=t,this.renderTarget2=t.clone(),this.renderTarget2.texture.name=`EffectComposer.rt2`,this.writeBuffer=this.renderTarget1,this.readBuffer=this.renderTarget2,this.renderToScreen=!0,this.passes=[],this.copyPass=new po(fo),this.copyPass.material.blending=0,this.timer=new F}swapBuffers(){let e=this.readBuffer;this.readBuffer=this.writeBuffer,this.writeBuffer=e}addPass(e){this.passes.push(e),e.setSize(this._width*this._pixelRatio,this._height*this._pixelRatio)}insertPass(e,t){this.passes.splice(t,0,e),e.setSize(this._width*this._pixelRatio,this._height*this._pixelRatio)}removePass(e){let t=this.passes.indexOf(e);t!==-1&&this.passes.splice(t,1)}isLastEnabledPass(e){for(let t=e+1;t<this.passes.length;t++)if(this.passes[t].enabled)return!1;return!0}render(e){this.timer.update(),e===void 0&&(e=this.timer.getDelta());let t=this.renderer.getRenderTarget(),n=!1;for(let t=0,r=this.passes.length;t<r;t++){let r=this.passes[t];if(r.enabled!==!1){if(r.renderToScreen=this.renderToScreen&&this.isLastEnabledPass(t),r.render(this.renderer,this.writeBuffer,this.readBuffer,e,n),r.needsSwap){if(n){let t=this.renderer.getContext(),n=this.renderer.state.buffers.stencil;n.setFunc(t.NOTEQUAL,1,0xffffffff),this.copyPass.render(this.renderer,this.writeBuffer,this.readBuffer,e),n.setFunc(t.EQUAL,1,0xffffffff)}this.swapBuffers()}mo!==void 0&&(r instanceof mo?n=!0:r instanceof ho&&(n=!1))}}this.renderer.setRenderTarget(t)}reset(e){if(e===void 0){let t=this.renderer.getSize(new W);this._pixelRatio=this.renderer.getPixelRatio(),this._width=t.width,this._height=t.height,(e=this.renderTarget1.clone()).setSize(this._width*this._pixelRatio,this._height*this._pixelRatio)}this.renderTarget1.dispose(),this.renderTarget2.dispose(),this.renderTarget1=e,this.renderTarget2=e.clone(),this.writeBuffer=this.renderTarget1,this.readBuffer=this.renderTarget2}setSize(e,t){this._width=e,this._height=t;let n=this._width*this._pixelRatio,r=this._height*this._pixelRatio;this.renderTarget1.setSize(n,r),this.renderTarget2.setSize(n,r);for(let e=0;e<this.passes.length;e++)this.passes[e].setSize(n,r)}setPixelRatio(e){this._pixelRatio=e,this.setSize(this._width,this._height)}dispose(){this.renderTarget1.dispose(),this.renderTarget2.dispose(),this.copyPass.dispose()}},_o=class extends so{constructor(e,t,n=null,r=null,i=null){super(),this.scene=e,this.camera=t,this.overrideMaterial=n,this.clearColor=r,this.clearAlpha=i,this.clear=!0,this.clearDepth=!1,this.needsSwap=!1,this.isRenderPass=!0,this._oldClearColor=new H}render(e,t,n){let r=e.autoClear,i,a;e.autoClear=!1,this.overrideMaterial!==null&&(a=this.scene.overrideMaterial,this.scene.overrideMaterial=this.overrideMaterial),this.clearColor!==null&&(e.getClearColor(this._oldClearColor),e.setClearColor(this.clearColor,e.getClearAlpha())),this.clearAlpha!==null&&(i=e.getClearAlpha(),e.setClearAlpha(this.clearAlpha)),this.clearDepth==1&&e.clearDepth(),e.setRenderTarget(this.renderToScreen?null:n),this.clear===!0&&e.clear(e.autoClearColor,e.autoClearDepth,e.autoClearStencil),e.render(this.scene,this.camera),this.clearColor!==null&&e.setClearColor(this._oldClearColor),this.clearAlpha!==null&&e.setClearAlpha(i),this.overrideMaterial!==null&&(this.scene.overrideMaterial=a),e.autoClear=r}},es={name:`LuminosityHighPassShader`,uniforms:{tDiffuse:{value:null},luminosityThreshold:{value:1},smoothWidth:{value:1},defaultColor:{value:new H(0)},defaultOpacity:{value:0}},vertexShader:`

		varying vec2 vUv;

		void main() {

			vUv = uv;

			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,fragmentShader:`

		uniform sampler2D tDiffuse;
		uniform vec3 defaultColor;
		uniform float defaultOpacity;
		uniform float luminosityThreshold;
		uniform float smoothWidth;

		varying vec2 vUv;

		void main() {

			vec4 texel = clamp( texture2D( tDiffuse, vUv ), 0.0, 65504.0 ); // clamp to the half float range to prevent NaN, negative and infinite values from propagating

			float v = luminance( texel.xyz );

			vec4 outputColor = vec4( defaultColor.rgb, defaultOpacity );

			float alpha = smoothstep( luminosityThreshold, luminosityThreshold + smoothWidth, v );

			gl_FragColor = mix( outputColor, texel, alpha );

		}`},ts=class e extends so{constructor(e,t=1,n,r){super(),this.strength=t,this.radius=n,this.threshold=r,this.resolution=e===void 0?new W(256,256):new W(e.x,e.y),this.clearColor=new H(0,0,0),this.needsSwap=!1,this.renderTargetsHorizontal=[],this.renderTargetsVertical=[],this.nMips=5;let i=Math.round(this.resolution.x/2),a=Math.round(this.resolution.y/2);this.renderTargetBright=new mr(i,a,{type:V,depthBuffer:!1}),this.renderTargetBright.texture.name=`UnrealBloomPass.bright`,this.renderTargetBright.texture.generateMipmaps=!1;for(let e=0;e<this.nMips;e++){let t=new mr(i,a,{type:V,depthBuffer:!1});t.texture.name=`UnrealBloomPass.h`+e,t.texture.generateMipmaps=!1,this.renderTargetsHorizontal.push(t);let n=new mr(i,a,{type:V,depthBuffer:!1});n.texture.name=`UnrealBloomPass.v`+e,n.texture.generateMipmaps=!1,this.renderTargetsVertical.push(n),i=Math.round(i/2),a=Math.round(a/2)}let o=es;this.highPassUniforms=_e.clone(o.uniforms),this.highPassUniforms.luminosityThreshold.value=r,this.highPassUniforms.smoothWidth.value=.01,this.materialHighPassFilter=new S({uniforms:this.highPassUniforms,vertexShader:o.vertexShader,fragmentShader:o.fragmentShader}),this.separableBlurMaterials=[];let s=[6,10,14,18,22];i=Math.round(this.resolution.x/2),a=Math.round(this.resolution.y/2);for(let e=0;e<this.nMips;e++)this.separableBlurMaterials.push(this._getSeparableBlurMaterial(s[e])),this.separableBlurMaterials[e].uniforms.invSize.value=new W(1/i,1/a),i=Math.round(i/2),a=Math.round(a/2);this.compositeMaterial=this._getCompositeMaterial(this.nMips),this.compositeMaterial.uniforms.blurTexture1.value=this.renderTargetsVertical[0].texture,this.compositeMaterial.uniforms.blurTexture2.value=this.renderTargetsVertical[1].texture,this.compositeMaterial.uniforms.blurTexture3.value=this.renderTargetsVertical[2].texture,this.compositeMaterial.uniforms.blurTexture4.value=this.renderTargetsVertical[3].texture,this.compositeMaterial.uniforms.blurTexture5.value=this.renderTargetsVertical[4].texture,this.compositeMaterial.uniforms.bloomStrength.value=t,this.compositeMaterial.uniforms.bloomRadius.value=.1;let c=[1,.8,.6,.4,.2];this.compositeMaterial.uniforms.bloomFactors.value=c,this.bloomTintColors=[new J(1,1,1),new J(1,1,1),new J(1,1,1),new J(1,1,1),new J(1,1,1)],this.compositeMaterial.uniforms.bloomTintColors.value=this.bloomTintColors,this.copyUniforms=_e.clone(fo.uniforms),this.blendMaterial=new S({uniforms:this.copyUniforms,vertexShader:fo.vertexShader,fragmentShader:fo.fragmentShader,premultipliedAlpha:!0,blending:2,depthTest:!1,depthWrite:!1,transparent:!0}),this._oldClearColor=new H,this._oldClearAlpha=1,this._basic=new fe,this._fsQuad=new uo(null)}dispose(){for(let e=0;e<this.renderTargetsHorizontal.length;e++)this.renderTargetsHorizontal[e].dispose();for(let e=0;e<this.renderTargetsVertical.length;e++)this.renderTargetsVertical[e].dispose();this.renderTargetBright.dispose();for(let e=0;e<this.separableBlurMaterials.length;e++)this.separableBlurMaterials[e].dispose();this.materialHighPassFilter.dispose(),this.compositeMaterial.dispose(),this.blendMaterial.dispose(),this._basic.dispose(),this._fsQuad.dispose()}setSize(e,t){let n=Math.round(e/2),r=Math.round(t/2);this.renderTargetBright.setSize(n,r);for(let e=0;e<this.nMips;e++)this.renderTargetsHorizontal[e].setSize(n,r),this.renderTargetsVertical[e].setSize(n,r),this.separableBlurMaterials[e].uniforms.invSize.value=new W(1/n,1/r),n=Math.round(n/2),r=Math.round(r/2)}render(t,n,r,i,a){t.getClearColor(this._oldClearColor),this._oldClearAlpha=t.getClearAlpha();let o=t.autoClear;t.autoClear=!1,t.setClearColor(this.clearColor,0),a&&t.state.buffers.stencil.setTest(!1),this.renderToScreen&&(this._fsQuad.material=this._basic,this._basic.map=r.texture,t.setRenderTarget(null),t.clear(),this._fsQuad.render(t)),this.highPassUniforms.tDiffuse.value=r.texture,this.highPassUniforms.luminosityThreshold.value=this.threshold,this._fsQuad.material=this.materialHighPassFilter,t.setRenderTarget(this.renderTargetBright),t.clear(),this._fsQuad.render(t);let s=this.renderTargetBright;for(let n=0;n<this.nMips;n++)this._fsQuad.material=this.separableBlurMaterials[n],this.separableBlurMaterials[n].uniforms.colorTexture.value=s.texture,this.separableBlurMaterials[n].uniforms.direction.value=e.BlurDirectionX,t.setRenderTarget(this.renderTargetsHorizontal[n]),t.clear(),this._fsQuad.render(t),this.separableBlurMaterials[n].uniforms.colorTexture.value=this.renderTargetsHorizontal[n].texture,this.separableBlurMaterials[n].uniforms.direction.value=e.BlurDirectionY,t.setRenderTarget(this.renderTargetsVertical[n]),t.clear(),this._fsQuad.render(t),s=this.renderTargetsVertical[n];this._fsQuad.material=this.compositeMaterial,this.compositeMaterial.uniforms.bloomStrength.value=this.strength,this.compositeMaterial.uniforms.bloomRadius.value=this.radius,this.compositeMaterial.uniforms.bloomTintColors.value=this.bloomTintColors,t.setRenderTarget(this.renderTargetsHorizontal[0]),t.clear(),this._fsQuad.render(t),this._fsQuad.material=this.blendMaterial,this.copyUniforms.tDiffuse.value=this.renderTargetsHorizontal[0].texture,a&&t.state.buffers.stencil.setTest(!0),this.renderToScreen?t.setRenderTarget(null):t.setRenderTarget(r),this._fsQuad.render(t),t.setClearColor(this._oldClearColor,this._oldClearAlpha),t.autoClear=o}_getSeparableBlurMaterial(e){let t=[],n=e/3;for(let r=0;r<e;r++)t.push(.39894*Math.exp(-.5*r*r/(n*n))/n);let r=[],i=[];for(let n=1;n<e;n+=2){let a=t[n],o=n+1<e?t[n+1]:0,s=a+o;r.push((n*a+(n+1)*o)/s),i.push(s)}return new S({defines:{KERNEL_PAIRS:r.length},uniforms:{colorTexture:{value:null},invSize:{value:new W(.5,.5)},direction:{value:new W(.5,.5)},centerWeight:{value:t[0]},gaussianOffsets:{value:r},gaussianWeights:{value:i}},vertexShader:`

				varying vec2 vUv;

				void main() {

					vUv = uv;
					gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

				}`,fragmentShader:`

				#include <common>

				varying vec2 vUv;

				uniform sampler2D colorTexture;
				uniform vec2 invSize;
				uniform vec2 direction;
				uniform float centerWeight;
				uniform float gaussianOffsets[KERNEL_PAIRS];
				uniform float gaussianWeights[KERNEL_PAIRS];

				void main() {

					vec3 diffuseSum = texture2D( colorTexture, vUv ).rgb * centerWeight;

					for ( int i = 0; i < KERNEL_PAIRS; i ++ ) {

						vec2 uvOffset = direction * invSize * gaussianOffsets[ i ];
						vec3 sample1 = texture2D( colorTexture, vUv + uvOffset ).rgb;
						vec3 sample2 = texture2D( colorTexture, vUv - uvOffset ).rgb;
						diffuseSum += ( sample1 + sample2 ) * gaussianWeights[ i ];

					}

					gl_FragColor = vec4( diffuseSum, 1.0 );

				}`})}_getCompositeMaterial(e){return new S({defines:{NUM_MIPS:e},uniforms:{blurTexture1:{value:null},blurTexture2:{value:null},blurTexture3:{value:null},blurTexture4:{value:null},blurTexture5:{value:null},bloomStrength:{value:1},bloomFactors:{value:null},bloomTintColors:{value:null},bloomRadius:{value:0}},vertexShader:`

				varying vec2 vUv;

				void main() {

					vUv = uv;
					gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

				}`,fragmentShader:`

				varying vec2 vUv;

				uniform sampler2D blurTexture1;
				uniform sampler2D blurTexture2;
				uniform sampler2D blurTexture3;
				uniform sampler2D blurTexture4;
				uniform sampler2D blurTexture5;
				uniform float bloomStrength;
				uniform float bloomRadius;
				uniform float bloomFactors[NUM_MIPS];
				uniform vec3 bloomTintColors[NUM_MIPS];

				float lerpBloomFactor( const in float factor ) {

					float mirrorFactor = 1.2 - factor;
					return mix( factor, mirrorFactor, bloomRadius );

				}

				void main() {

					// 3.0 for backwards compatibility with previous alpha-based intensity
					vec3 bloom = 3.0 * bloomStrength * (
						lerpBloomFactor( bloomFactors[ 0 ] ) * bloomTintColors[ 0 ] * texture2D( blurTexture1, vUv ).rgb +
						lerpBloomFactor( bloomFactors[ 1 ] ) * bloomTintColors[ 1 ] * texture2D( blurTexture2, vUv ).rgb +
						lerpBloomFactor( bloomFactors[ 2 ] ) * bloomTintColors[ 2 ] * texture2D( blurTexture3, vUv ).rgb +
						lerpBloomFactor( bloomFactors[ 3 ] ) * bloomTintColors[ 3 ] * texture2D( blurTexture4, vUv ).rgb +
						lerpBloomFactor( bloomFactors[ 4 ] ) * bloomTintColors[ 4 ] * texture2D( blurTexture5, vUv ).rgb
					);

					float bloomAlpha = max( bloom.r, max( bloom.g, bloom.b ) );
					gl_FragColor = vec4( bloom, bloomAlpha );

				}`})}};ts.BlurDirectionX=new W(1,0),ts.BlurDirectionY=new W(0,1);var ns={name:`OutputShader`,uniforms:{tDiffuse:{value:null},toneMappingExposure:{value:1}},vertexShader:`
		precision highp float;

		uniform mat4 modelViewMatrix;
		uniform mat4 projectionMatrix;

		attribute vec3 position;
		attribute vec2 uv;

		varying vec2 vUv;

		void main() {

			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,fragmentShader:`

		precision highp float;

		uniform sampler2D tDiffuse;

		#include <tonemapping_pars_fragment>
		#include <colorspace_pars_fragment>

		varying vec2 vUv;

		void main() {

			gl_FragColor = texture2D( tDiffuse, vUv );

			// tone mapping

			#ifdef LINEAR_TONE_MAPPING

				gl_FragColor.rgb = LinearToneMapping( gl_FragColor.rgb );

			#elif defined( REINHARD_TONE_MAPPING )

				gl_FragColor.rgb = ReinhardToneMapping( gl_FragColor.rgb );

			#elif defined( CINEON_TONE_MAPPING )

				gl_FragColor.rgb = CineonToneMapping( gl_FragColor.rgb );

			#elif defined( ACES_FILMIC_TONE_MAPPING )

				gl_FragColor.rgb = ACESFilmicToneMapping( gl_FragColor.rgb );

			#elif defined( AGX_TONE_MAPPING )

				gl_FragColor.rgb = AgXToneMapping( gl_FragColor.rgb );

			#elif defined( NEUTRAL_TONE_MAPPING )

				gl_FragColor.rgb = NeutralToneMapping( gl_FragColor.rgb );

			#elif defined( CUSTOM_TONE_MAPPING )

				gl_FragColor.rgb = CustomToneMapping( gl_FragColor.rgb );

			#endif

			// color space

			#ifdef SRGB_TRANSFER

				gl_FragColor = sRGBTransferOETF( gl_FragColor );

			#endif

		}`},rs=class extends so{constructor(){super(),this.isOutputPass=!0,this.uniforms=_e.clone(ns.uniforms),this.material=new O({name:ns.name,uniforms:this.uniforms,vertexShader:ns.vertexShader,fragmentShader:ns.fragmentShader}),this._fsQuad=new uo(this.material),this._outputColorSpace=null,this._toneMapping=null}render(e,t,n){this.uniforms.tDiffuse.value=n.texture,this.uniforms.toneMappingExposure.value=e.toneMappingExposure,(this._outputColorSpace!==e.outputColorSpace||this._toneMapping!==e.toneMapping)&&(this._outputColorSpace=e.outputColorSpace,this._toneMapping=e.toneMapping,this.material.defines={},k.getTransfer(this._outputColorSpace)===`srgb`&&(this.material.defines.SRGB_TRANSFER=``),this._toneMapping===1?this.material.defines.LINEAR_TONE_MAPPING=``:this._toneMapping===2?this.material.defines.REINHARD_TONE_MAPPING=``:this._toneMapping===3?this.material.defines.CINEON_TONE_MAPPING=``:this._toneMapping===4?this.material.defines.ACES_FILMIC_TONE_MAPPING=``:this._toneMapping===6?this.material.defines.AGX_TONE_MAPPING=``:this._toneMapping===7?this.material.defines.NEUTRAL_TONE_MAPPING=``:this._toneMapping===5&&(this.material.defines.CUSTOM_TONE_MAPPING=``),this.material.needsUpdate=!0),this.renderToScreen===!0?e.setRenderTarget(null):(e.setRenderTarget(t),this.clear&&e.clear(e.autoClearColor,e.autoClearDepth,e.autoClearStencil)),this._fsQuad.render(e)}dispose(){this.material.dispose(),this._fsQuad.dispose()}},is={uniforms:{tDiffuse:{value:null},tBloom:{value:null},uDispersion:{value:.006},uVignette:{value:.45},uAspect:{value:16/9},uSaturation:{value:1.15},uBloom:{value:1},uContrast:{value:1},uHeat:{value:0},uHorizon:{value:.5},uTime:{value:0},uGrain:{value:0}},vertexShader:`varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,fragmentShader:`
    uniform sampler2D tDiffuse, tBloom; uniform float uDispersion, uVignette, uAspect, uSaturation, uBloom, uContrast, uHeat, uHorizon, uTime, uGrain; varying vec2 vUv;
    float grainHash(vec2 p) { vec3 a = fract(vec3(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
    void main() {
      vec2 c = vUv - 0.5;
      // 熱浪：貼近地平線的熱空氣使影像上下抖動（uHeat = 振幅，畫面高的比例；0 = 關）。只在地平線附近的窄帶
      if (uHeat > 0.0) {
        float dy = (vUv.y - uHorizon) / 0.055, band = exp(-dy * dy);
        c += vec2(0.35, 1.0) * uHeat * band * (sin(vUv.x * 95.0 + vUv.y * 210.0 - uTime * 9.0) + 0.6 * sin(vUv.x * 41.0 - vUv.y * 330.0 + uTime * 13.0));
      }
      // 色散：紅綠藍以不同放大率取樣，邊緣才明顯（Blender Lens Distortion dispersion 0.012）
      float r2 = dot(c, c);
      // bloom 在此相加（見 makeComposer）：與先疊加到場景再取樣只差在半解析度的 bloom 少一次雙線性內插（它已模糊成平滑的光暈）
      vec2 uR = 0.5 + c * (1.0 + uDispersion * r2 * 2.0), uG = 0.5 + c * (1.0 + uDispersion * r2), uB = 0.5 + c;
      // uBloom = 0：bloom 停用（見 makeComposer），緩衝裡是停用前最後一幀的結果，不可再加
      vec3 col = vec3(texture2D(tDiffuse, uR).r + uBloom * texture2D(tBloom, uR).r,
                      texture2D(tDiffuse, uG).g + uBloom * texture2D(tBloom, uG).g,
                      texture2D(tDiffuse, uB).b + uBloom * texture2D(tBloom, uB).b);
      // 暗角：柔邊橢圓遮罩（Blender：Ellipse 0.95×0.85 + 模糊，MULTIPLY 0.45）
      vec2 e = c / vec2(0.475, 0.425);
      float mask = 1.0 - smoothstep(0.55, 1.45, length(e));
      // 飽和度：three.js 的 AgX 比 Blender「AgX - Base Contrast」淡（與 v4 同幀比對，網頁版飽和度低 ~10~20%）
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(lum), col, uSaturation), 0.0);
      // 對比（three 的 AgX 沒有 Look；近似 Blender「AgX - Medium High Contrast」）：在對數域以 18% 灰為軸放大亮度
      // （log2 亮度 × uContrast），依亮度等比縮放三色，色相與飽和度不變。uContrast = 1 時不變
      if (uContrast != 1.0) col *= pow(max(lum, 1e-6) / 0.18, uContrast - 1.0);
      // 底片顆粒：乘上去的比例雜訊（uGrain = 振幅），同時打散天空漸層的 8 位元色帶；隨 uTime 變化，同一幀重算相同
      if (uGrain > 0.0) col *= 1.0 + uGrain * (grainHash(gl_FragCoord.xy + fract(uTime * 7.13) * 511.0) - 0.5);
      gl_FragColor = vec4(col * mix(1.0, mask, uVignette), 1.0);
    }`},as={uniforms:{tDiffuse:{value:null},tDepth:{value:null},uNear:{value:.1},uFar:{value:1e3},uFocus:{value:10},uK:{value:0},uMaxR:{value:16},uMinC:{value:0},uNearOnly:{value:0},uTexel:{value:new W}},vertexShader:is.vertexShader,fragmentShader:`
    uniform sampler2D tDiffuse, tDepth; uniform float uNear, uFar, uFocus, uK, uMaxR, uMinC, uNearOnly; uniform vec2 uTexel; varying vec2 vUv;
    float viewZ(vec2 uv) { float z = texture2D(tDepth, uv).x * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
    // uNearOnly = 1：只有比對焦距離近的才模糊
    float coc(float z) { float e = 1.0 / z - 1.0 / uFocus; return min(uK * (uNearOnly > 0.5 ? max(e, 0.0) : abs(e)), uMaxR); }
    void main() {
      float zC = viewZ(vUv), cC = coc(zC);
      vec3 acc = texture2D(tDiffuse, vUv).rgb; float wsum = 1.0;
      for (int i = 1; i < 64; i++) {
        float r = sqrt(float(i) / 63.0) * uMaxR, a = float(i) * 2.39996;
        vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uTexel;
        float zS = viewZ(uv), cS = coc(zS);
        if (zS > zC) cS = min(cS, cC);
        float w = clamp(cS - r + 1.0, 0.0, 1.0);
        acc += w * texture2D(tDiffuse, uv).rgb; wsum += w;
      }
      acc /= wsum;
      // 權重有 1 px 的柔邊，uMaxR 小時連合焦處也會糊掉約 1 px：uMinC > 0 時模糊圈半徑低於它的像素保持原樣
      if (uMinC > 0.0) acc = mix(texture2D(tDiffuse, vUv).rgb, acc, smoothstep(uMinC, 2.0 * uMinC, cC));
      gl_FragColor = vec4(acc, 1.0);
    }`};function os(e,t,n,r,i,a={}){let o=new go(e,new mr(r,i,{type:V,samples:4}));o.renderTarget1.samples=0;let s=o.render.bind(o),c,l;o.render=e=>{o.readBuffer=o.renderTarget2,o.writeBuffer=o.renderTarget1,l.uniforms.uBloom.value=+!!c.enabled,s(e)};let u=new _o(t,n);o.addPass(u);let d=null;a.dof&&(o.renderTarget2.depthTexture=new ot(r,i),d=new po(as),d.uniforms.tDepth.value=o.renderTarget2.depthTexture,d.uniforms.uTexel.value.set(1/r,1/i),d.enabled=!1,o.addPass(d)),c=new ts(new W(r,i),.25,.6,3),o.addPass(c);let f=c._fsQuad,p=f.render.bind(f);f.render=e=>{f.material!==c.blendMaterial&&p(e)},l=new po(is),l.uniforms.tBloom.value=c.renderTargetsHorizontal[0].texture,o.addPass(l),o.addPass(new rs);let m=null,h=null,g=null,_=e=>new S({uniforms:{tDiffuse:{value:null},uW:{value:1}},vertexShader:is.vertexShader,fragmentShader:`uniform sampler2D tDiffuse; uniform float uW; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb * uW, 1.0); }`,depthTest:!1,depthWrite:!1,...e?{blending:5,blendSrc:201,blendDst:201,blendEquation:100}:{}});return{composer:o,bloom:c,lens:l,dof:d,renderAccum:function(r,i,a){let s=o.renderTarget2;m||(m=new mr(s.width,s.height,{type:v,depthBuffer:!1}),h=new uo(_(!0)),g=new uo(_(!1)));let c=e.getRenderTarget(),l=e.autoClear;for(let a=0;a<r;a++)i(a),e.autoClear=!0,e.setRenderTarget(s),e.render(t,n),e.autoClear=!1,e.setRenderTarget(m),a===0&&e.clear(),h.material.uniforms.tDiffuse.value=s.texture,h.material.uniforms.uW.value=1/r,h.render(e);e.setRenderTarget(s),g.material.uniforms.tDiffuse.value=m.texture,g.render(e),e.autoClear=l,e.setRenderTarget(c),a&&a(),u.enabled=!1;try{o.render()}finally{u.enabled=!0}}}}var ss=4,cs=3,ls=2.5,us=.015,ds=[.45,.95,.8],fs=1.6,ps=2.4,ms=new J(.55,.62,1).normalize().multiplyScalar(5.6),hs=.9,gs=.8;q.degToRad(5);var _s=e=>()=>{e=e+0x6d2b79f5|0;let t=Math.imul(e^e>>>15,1|e);return(((t=t+Math.imul(t^t>>>7,61|t)^t)^t>>>14)>>>0)/4294967296};function ec(e,{meta:{samples:t,t0:n,dt:r},data:i},a){let o=e.attributes.position,s=e.attributes.tangent3,c=e.attributes.info,l=(e,n)=>i[(Math.min(Math.max(e,0),t-1)*ss+a)*3+n];for(let e=0;e<t;e++)for(let t=0;t<2;t++){for(let n=0;n<3;n++)o.array[e*6+t*3+n]=l(e,n),s.array[e*6+t*3+n]=(l(e+1,n)-l(e-1,n))/r;c.array[e*4+t*2]=n+e*r,c.array[e*4+t*2+1]=t*2-1}o.needsUpdate=s.needsUpdate=c.needsUpdate=!0}function tc({renderer:e,canvas:t,W:n,H:r,rSun:i=.02,fps:a=30,centerVec:o=[0,0,0]}){let s=new y,c=new y;s.background=new H(0);let l=new ct(40,n/r,.005,300),u=new re(0,n,r,0,-1,1),d={value:1},f={uT:{value:0},uFull:{value:0},uStart:{value:0},uPixel:{value:0}},p=function(e){let t=_s(352143),n=new Float32Array(21e3),r=new Float32Array(21e3),i=new Float32Array(7e3),a=new J,o=new b().setFromEuler(new it(1,.3,.4));for(let e=0;e<7e3;e++){let s=t()*2*Math.PI,c=e%5<2,l=c?(t()+t()+t()-1.5)*.22:t()*2-1,u=Math.sqrt(1-l*l);a.set(u*Math.cos(s),l,u*Math.sin(s)).applyQuaternion(o).multiplyScalar(100).toArray(n,e*3);let d=t()**(c?9:6),f=t(),p=.14+1.1*d;r.set([p*(.75+.25*f),p*.85,p*(1-.3*f)],e*3),i[e]=1.8+1.8*d}let s=new lt;s.setAttribute(`position`,new z(n,3)),s.setAttribute(`color`,new z(r,3)),s.setAttribute(`size`,new z(i,1));let c=new S({uniforms:{uPx:e},transparent:!0,depthWrite:!1,blending:2,vertexShader:`attribute vec3 color; attribute float size; uniform float uPx; varying vec3 vC; void main() { vC = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = max(size * uPx, 1.0); }`,fragmentShader:`varying vec3 vC; void main() { float d = length(gl_PointCoord - 0.5); gl_FragColor = vec4(vC * smoothstep(0.5, 0.1, d), 1.0); }`}),l=new ne(s,c);return l.frustumCulled=!1,l.renderOrder=-10,l}(d);s.add(p);let m=null,{composer:h,lens:g,bloom:_}=os(e,s,l,n*e.getPixelRatio(),r*e.getPixelRatio());g.uniforms.uDispersion.value=0,g.uniforms.uVignette.value=.2,_.strength=.35,_.radius=.6,_.threshold=.9;let v=new fa(l,t);v.enabled=!1,v.enablePan=!1,v.enableDamping=!0,v.minDistance=.12,v.maxDistance=25;let ee=new J(...o),x=new J,te=new J;v.target.copy(ee),l.position.copy(ee).add(ms);let C=!1,w=0,T=null,E=n,D=r,ie=[];function O(){l.aspect=E/D,l.updateProjectionMatrix(),Object.assign(u,{right:E,top:D}),u.updateProjectionMatrix(),d.value=D/1080*e.getPixelRatio(),f.uPixel.value=ps*Math.max(D,720)/1080*Math.tan(q.degToRad(l.fov/2))/D;let t=Math.max(D/1080,.85);for(let e of[...ie,...m?.labels??[]])e.scale.set(e.userData.size[0]*t,e.userData.size[1]*t,1)}O();let B=()=>{let e=l.position.clone();v.enableDamping=!1,v.update(),v.enableDamping=!0,l.position.copy(e)},A=e=>{C=e,T={s:0,from:l.position.distanceTo(v.target),to:e?hs:ms.length()}},U=()=>{let e=document.querySelector(`#follow`);e&&(e.textContent=C?`對準質心 (F)`:`跟隨行星 (F)`)};function ae(t,n,r,i){w=q.clamp(w+(C?n:-n)/gs,0,1),x.copy(m?.center??ee).lerp(r[cs].position,w*w*(3-2*w)),l.position.add(te.copy(x).sub(v.target)),v.target.copy(x),T&&(T.s=Math.min(T.s+n/gs,1),te.copy(l.position).sub(x).setLength(T.from*(T.to/T.from)**(T.s*T.s*(3-2*T.s))),l.position.copy(x).add(te),T.s===1&&(T=null)),v.update(n),l.updateMatrixWorld(),p.position.copy(l.position),e.toneMappingExposure=1,g.uniforms.uTime.value=t/a,h.render(),r.forEach((e,t)=>{te.copy(e.position).project(l),i[t].visible=e.visible&&te.z<1&&Math.abs(te.x)<1.1&&Math.abs(te.y)<1.1,i[t].position.set(Math.round((te.x*.5+.5)*E),Math.round((te.y*.5+.5)*D),0)});let{autoClear:o}=e;e.autoClear=!1,e.setRenderTarget(null),e.render(c,u),e.autoClear=o}return{scene:s,overlay:c,camera:l,controls:v,composer:h,trail:f,center:ee,rSun:i,extraOverlays:ie,get follow(){return C},get source(){return m},get stateCam(){return{follow:C,k:w,zoom:T,offset:l.position.clone().sub(v.target)}},restoreCam(e){({follow:C,k:w,zoom:T}=e),l.position.copy(v.target).add(e.offset),U()},layout:O,stopInertia:B,setFollow:A,syncFollow:U,resetView:()=>{B(),C=!1,w=0,T=null;let e=m?.center??ee;v.target.copy(e),l.position.copy(e).add(ms),v.update(),U()},renderWith:ae,setSource:function(e){B(),m&&(s.remove(m.group),c.remove(...m.labels)),m=e,e&&(s.add(e.group),c.add(...e.labels)),O()},update(e,t){m&&(m.update(t),ae(e,t,m.bodies,m.labels))},setActive(e){v.enabled=e,e||B()},resize(e,t){E=e,D=t,h.setSize(E,D),O()},bindUI(){let e=document.querySelector(`#follow`),t=()=>{A(!C),U()};e&&(e.onclick=t),addEventListener(`keydown`,e=>{!v.enabled||e.repeat||e.target.matches?.(`input:not([type=range]), textarea, select`)||e.code===`KeyF`&&t()})}}}new Int32Array(new Float64Array(1).buffer);function nc(e,t){if(t===0)return console.warn(`THREE.BufferGeometryUtils.toTrianglesDrawMode(): Geometry already defined as triangles.`),e;if(t===2||t===1){let n=e.getIndex();if(n===null){let t=[],r=e.getAttribute(`position`);if(r!==void 0){for(let e=0;e<r.count;e++)t.push(e);e.setIndex(t),n=e.getIndex()}else return console.error(`THREE.BufferGeometryUtils.toTrianglesDrawMode(): Undefined position attribute. Processing not possible.`),e}let r=n.count-2,i=[];if(t===2)for(let e=1;e<=r;e++)i.push(n.getX(0)),i.push(n.getX(e)),i.push(n.getX(e+1));else for(let e=0;e<r;e++)e%2==0?(i.push(n.getX(e)),i.push(n.getX(e+1)),i.push(n.getX(e+2))):(i.push(n.getX(e+2)),i.push(n.getX(e+1)),i.push(n.getX(e)));return i.length/3!==r&&console.error(`THREE.BufferGeometryUtils.toTrianglesDrawMode(): Unable to generate correct amount of triangles.`),e.setIndex(i),e.clearGroups(),e}return console.error(`THREE.BufferGeometryUtils.toTrianglesDrawMode(): Unknown draw mode:`,t),e}function rc(e){let t=new Map,n=new Map,r=e.clone();return ic(e,r,function(e,r){t.set(r,e),n.set(e,r)}),r.traverse(function(e){if(!e.isSkinnedMesh)return;let r=t.get(e),i=r.skeleton.bones;e.skeleton=r.skeleton.clone(),e.bindMatrix.copy(r.bindMatrix),e.skeleton.bones=i.map(function(e){return n.get(e)}),e.bind(e.skeleton,e.bindMatrix)}),r}function ic(e,t,n){n(e,t);for(let r=0;r<e.children.length;r++)ic(e.children[r],t.children[r],n)}var ac=class extends G{constructor(e){super(e),this.dracoLoader=null,this.ktx2Loader=null,this.meshoptDecoder=null,this.pluginCallbacks=[],this.register(function(e){return new uc(e)}),this.register(function(e){return new dc(e)}),this.register(function(e){return new fc(e)}),this.register(function(e){return new rl(e)}),this.register(function(e){return new il(e)}),this.register(function(e){return new al(e)}),this.register(function(e){return new mc(e)}),this.register(function(e){return new hc(e)}),this.register(function(e){return new gc(e)}),this.register(function(e){return new _c(e)}),this.register(function(e){return new lc(e)}),this.register(function(e){return new el(e)}),this.register(function(e){return new pc(e)}),this.register(function(e){return new nl(e)}),this.register(function(e){return new tl(e)}),this.register(function(e){return new sc(e)}),this.register(function(e){return new ol(e,Q.EXT_MESHOPT_COMPRESSION)}),this.register(function(e){return new ol(e,Q.KHR_MESHOPT_COMPRESSION)}),this.register(function(e){return new sl(e)})}load(e,t,n,r){let i=this,a;if(this.resourcePath!==``)a=this.resourcePath;else if(this.path!==``){let t=ut.extractUrlBase(e);a=ut.resolveURL(t,this.path)}else a=ut.extractUrlBase(e);this.manager.itemStart(e);let o=function(t){r?r(t):console.error(t),i.manager.itemError(e),i.manager.itemEnd(e)},s=new T(this.manager);s.setPriority(this.priority),s.setCache(this.cache),s.setPath(this.path),s.setResponseType(`arraybuffer`),s.setRequestHeader(this.requestHeader),s.setWithCredentials(this.withCredentials),s.load(e,function(n){try{i.parse(n,a,function(n){t(n),i.manager.itemEnd(e)},o)}catch(e){o(e)}},n,o)}setDRACOLoader(e){return this.dracoLoader=e,this}setKTX2Loader(e){return this.ktx2Loader=e,this}setMeshoptDecoder(e){return this.meshoptDecoder=e,this}register(e){return this.pluginCallbacks.indexOf(e)===-1&&this.pluginCallbacks.push(e),this}unregister(e){return this.pluginCallbacks.indexOf(e)!==-1&&this.pluginCallbacks.splice(this.pluginCallbacks.indexOf(e),1),this}parse(e,t,n,r){let i,a={},o={},s=new TextDecoder;if(typeof e==`string`)i=JSON.parse(e);else if(e instanceof ArrayBuffer){if(s.decode(new Uint8Array(e,0,4))===cl){try{a[Q.KHR_BINARY_GLTF]=new dl(e)}catch(e){r&&r(e);return}i=JSON.parse(a[Q.KHR_BINARY_GLTF].content)}else i=JSON.parse(s.decode(e))}else i=e;if(i.asset===void 0||i.asset.version[0]<2){r&&r(Error(`THREE.GLTFLoader: Unsupported asset. glTF versions >=2.0 are supported.`));return}let c=new _u(i,{path:t||this.resourcePath||``,crossOrigin:this.crossOrigin,priority:this.priority,cache:this.cache,withCredentials:this.withCredentials,requestHeader:this.requestHeader,manager:this.manager,ktx2Loader:this.ktx2Loader,meshoptDecoder:this.meshoptDecoder});c.fileLoader.setRequestHeader(this.requestHeader);for(let e=0;e<this.pluginCallbacks.length;e++){let t=this.pluginCallbacks[e](c);t.name||console.error(`THREE.GLTFLoader: Invalid plugin found: missing name`),o[t.name]=t,a[t.name]=!0}if(i.extensionsUsed)for(let e=0;e<i.extensionsUsed.length;++e){let t=i.extensionsUsed[e],n=i.extensionsRequired||[];switch(t){case Q.KHR_MATERIALS_UNLIT:a[t]=new cc;break;case Q.KHR_DRACO_MESH_COMPRESSION:a[t]=new fl(i,this.dracoLoader);break;case Q.KHR_TEXTURE_TRANSFORM:a[t]=new pl;break;case Q.KHR_MESH_QUANTIZATION:a[t]=new ml;break;default:n.indexOf(t)>=0&&o[t]===void 0&&console.warn(`THREE.GLTFLoader: Unknown extension "`+t+`".`)}}c.setExtensions(a),c.setPlugins(o),c.parse(n,r)}parseAsync(e,t){let n=this;return new Promise(function(r,i){n.parse(e,t,r,i)})}};function oc(){let e={};return{get:function(t){return e[t]},add:function(t,n){e[t]=n},remove:function(t){delete e[t]},removeAll:function(){e={}}}}function Z(e,t,n){let r=e.json.materials[t];return r.extensions&&r.extensions[n]?r.extensions[n]:null}var Q={KHR_BINARY_GLTF:`KHR_binary_glTF`,KHR_DRACO_MESH_COMPRESSION:`KHR_draco_mesh_compression`,KHR_LIGHTS_PUNCTUAL:`KHR_lights_punctual`,KHR_MATERIALS_CLEARCOAT:`KHR_materials_clearcoat`,KHR_MATERIALS_DIFFUSE_ROUGHNESS:`KHR_materials_diffuse_roughness`,KHR_MATERIALS_DISPERSION:`KHR_materials_dispersion`,KHR_MATERIALS_IOR:`KHR_materials_ior`,KHR_MATERIALS_SHEEN:`KHR_materials_sheen`,KHR_MATERIALS_SPECULAR:`KHR_materials_specular`,KHR_MATERIALS_TRANSMISSION:`KHR_materials_transmission`,KHR_MATERIALS_IRIDESCENCE:`KHR_materials_iridescence`,KHR_MATERIALS_ANISOTROPY:`KHR_materials_anisotropy`,KHR_MATERIALS_UNLIT:`KHR_materials_unlit`,KHR_MATERIALS_VOLUME:`KHR_materials_volume`,KHR_TEXTURE_BASISU:`KHR_texture_basisu`,KHR_TEXTURE_TRANSFORM:`KHR_texture_transform`,KHR_MESH_QUANTIZATION:`KHR_mesh_quantization`,KHR_MATERIALS_EMISSIVE_STRENGTH:`KHR_materials_emissive_strength`,EXT_MATERIALS_BUMP:`EXT_materials_bump`,EXT_TEXTURE_WEBP:`EXT_texture_webp`,EXT_TEXTURE_AVIF:`EXT_texture_avif`,EXT_MESHOPT_COMPRESSION:`EXT_meshopt_compression`,KHR_MESHOPT_COMPRESSION:`KHR_meshopt_compression`,EXT_MESH_GPU_INSTANCING:`EXT_mesh_gpu_instancing`},sc=class{constructor(e){this.parser=e,this.name=Q.KHR_LIGHTS_PUNCTUAL,this.cache={refs:{},uses:{}}}_markDefs(){let e=this.parser,t=this.parser.json.nodes||[];for(let n=0,r=t.length;n<r;n++){let r=t[n];r.extensions&&r.extensions[this.name]&&r.extensions[this.name].light!==void 0&&e._addNodeRef(this.cache,r.extensions[this.name].light)}}_loadLight(e){let t=this.parser,n=`light:`+e,r=t.cache.get(n);if(r)return r;let i=t.json,a=((i.extensions&&i.extensions[this.name]||{}).lights||[])[e],s,c=new H(0xffffff);a.color!==void 0&&c.setRGB(a.color[0],a.color[1],a.color[2],tn);let l=a.range===void 0?0:a.range;switch(a.type){case`directional`:(s=new o(c)).target.position.set(0,0,-1),s.add(s.target);break;case`point`:s=new w(c),s.distance=l;break;case`spot`:s=new se(c),s.distance=l,a.spot=a.spot||{},a.spot.innerConeAngle=a.spot.innerConeAngle===void 0?0:a.spot.innerConeAngle,a.spot.outerConeAngle=a.spot.outerConeAngle===void 0?Math.PI/4:a.spot.outerConeAngle,s.angle=a.spot.outerConeAngle,s.penumbra=1-a.spot.innerConeAngle/a.spot.outerConeAngle,s.target.position.set(0,0,-1),s.add(s.target);break;default:throw Error(`THREE.GLTFLoader: Unexpected light type: `+a.type)}return s.position.set(0,0,0),du(s,a),a.intensity!==void 0&&(s.intensity=a.intensity),s.name=t.createUniqueName(a.name||`light_`+e),r=Promise.resolve(s),t.cache.add(n,r),r}getDependency(e,t){if(e===`light`)return this._loadLight(t)}createNodeAttachment(e){let t=this,n=this.parser,r=n.json.nodes[e],i=(r.extensions&&r.extensions[this.name]||{}).light;return i===void 0?null:this._loadLight(i).then(function(e){return n._getNodeRef(t.cache,i,e)})}},cc=class{constructor(){this.name=Q.KHR_MATERIALS_UNLIT}getMaterialType(){return fe}extendParams(e,t,n){let r=[];e.color=new H(1,1,1),e.opacity=1;let i=t.pbrMetallicRoughness;if(i){if(Array.isArray(i.baseColorFactor)){let t=i.baseColorFactor;e.color.setRGB(t[0],t[1],t[2],tn),e.opacity=t[3]}i.baseColorTexture!==void 0&&r.push(n.assignTexture(e,`map`,i.baseColorTexture,E))}return Promise.all(r)}},lc=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_EMISSIVE_STRENGTH}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);return n===null||n.emissiveStrength!==void 0&&(t.emissiveIntensity=n.emissiveStrength),Promise.resolve()}},uc=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_CLEARCOAT}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];if(n.clearcoatFactor!==void 0&&(t.clearcoat=n.clearcoatFactor),n.clearcoatTexture!==void 0&&r.push(this.parser.assignTexture(t,`clearcoatMap`,n.clearcoatTexture)),n.clearcoatRoughnessFactor!==void 0&&(t.clearcoatRoughness=n.clearcoatRoughnessFactor),n.clearcoatRoughnessTexture!==void 0&&r.push(this.parser.assignTexture(t,`clearcoatRoughnessMap`,n.clearcoatRoughnessTexture)),n.clearcoatNormalTexture!==void 0&&(r.push(this.parser.assignTexture(t,`clearcoatNormalMap`,n.clearcoatNormalTexture)),n.clearcoatNormalTexture.scale!==void 0)){let e=n.clearcoatNormalTexture.scale;t.clearcoatNormalScale=new W(e,e)}return Promise.all(r)}},dc=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_DIFFUSE_ROUGHNESS}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];return t.diffuseRoughness=n.diffuseRoughnessFactor===void 0?0:n.diffuseRoughnessFactor,n.diffuseRoughnessTexture!==void 0&&r.push(this.parser.assignTexture(t,`diffuseRoughnessMap`,n.diffuseRoughnessTexture)),Promise.all(r)}},fc=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_DISPERSION}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);return n===null||(t.dispersion=n.dispersion===void 0?0:n.dispersion),Promise.resolve()}},pc=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_IRIDESCENCE}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];return n.iridescenceFactor!==void 0&&(t.iridescence=n.iridescenceFactor),n.iridescenceTexture!==void 0&&r.push(this.parser.assignTexture(t,`iridescenceMap`,n.iridescenceTexture)),n.iridescenceIor!==void 0&&(t.iridescenceIOR=n.iridescenceIor),n.iridescenceThicknessMinimum!==void 0&&(t.iridescenceThicknessMinimum=n.iridescenceThicknessMinimum),n.iridescenceThicknessMaximum!==void 0&&(t.iridescenceThicknessMaximum=n.iridescenceThicknessMaximum),n.iridescenceThicknessTexture!==void 0&&r.push(this.parser.assignTexture(t,`iridescenceThicknessMap`,n.iridescenceThicknessTexture)),Promise.all(r)}},mc=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_SHEEN}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];if(t.sheenColor=new H(0,0,0),t.sheenRoughness=0,t.sheen=1,n.sheenColorFactor!==void 0){let e=n.sheenColorFactor;t.sheenColor.setRGB(e[0],e[1],e[2],tn)}return n.sheenRoughnessFactor!==void 0&&(t.sheenRoughness=n.sheenRoughnessFactor),n.sheenColorTexture!==void 0&&r.push(this.parser.assignTexture(t,`sheenColorMap`,n.sheenColorTexture,E)),n.sheenRoughnessTexture!==void 0&&r.push(this.parser.assignTexture(t,`sheenRoughnessMap`,n.sheenRoughnessTexture)),Promise.all(r)}},hc=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_TRANSMISSION}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];return n.transmissionFactor!==void 0&&(t.transmission=n.transmissionFactor),n.transmissionTexture!==void 0&&r.push(this.parser.assignTexture(t,`transmissionMap`,n.transmissionTexture)),Promise.all(r)}},gc=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_VOLUME}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];t.thickness=n.thicknessFactor===void 0?0:n.thicknessFactor,n.thicknessTexture!==void 0&&r.push(this.parser.assignTexture(t,`thicknessMap`,n.thicknessTexture)),t.attenuationDistance=n.attenuationDistance||1/0;let i=n.attenuationColor||[1,1,1];return t.attenuationColor=new H().setRGB(i[0],i[1],i[2],tn),Promise.all(r)}},_c=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_IOR}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);return n===null||(t.ior=n.ior===void 0?1.5:n.ior,t.ior===0&&(t.ior=1e3)),Promise.resolve()}},el=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_SPECULAR}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];t.specularIntensity=n.specularFactor===void 0?1:n.specularFactor,n.specularTexture!==void 0&&r.push(this.parser.assignTexture(t,`specularIntensityMap`,n.specularTexture));let i=n.specularColorFactor||[1,1,1];return t.specularColor=new H().setRGB(i[0],i[1],i[2],tn),n.specularColorTexture!==void 0&&r.push(this.parser.assignTexture(t,`specularColorMap`,n.specularColorTexture,E)),Promise.all(r)}},tl=class{constructor(e){this.parser=e,this.name=Q.EXT_MATERIALS_BUMP}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];return t.bumpScale=n.bumpFactor===void 0?1:n.bumpFactor,n.bumpTexture!==void 0&&r.push(this.parser.assignTexture(t,`bumpMap`,n.bumpTexture)),Promise.all(r)}},nl=class{constructor(e){this.parser=e,this.name=Q.KHR_MATERIALS_ANISOTROPY}getMaterialType(e){return Z(this.parser,e,this.name)===null?null:R}extendMaterialParams(e,t){let n=Z(this.parser,e,this.name);if(n===null)return Promise.resolve();let r=[];return n.anisotropyStrength!==void 0&&(t.anisotropy=n.anisotropyStrength),n.anisotropyRotation!==void 0&&(t.anisotropyRotation=n.anisotropyRotation),n.anisotropyTexture!==void 0&&r.push(this.parser.assignTexture(t,`anisotropyMap`,n.anisotropyTexture)),Promise.all(r)}},rl=class{constructor(e){this.parser=e,this.name=Q.KHR_TEXTURE_BASISU}loadTexture(e){let t=this.parser,n=t.json,r=n.textures[e];if(!r.extensions||!r.extensions[this.name])return null;let i=r.extensions[this.name],a=t.options.ktx2Loader;if(!a){if(n.extensionsRequired&&n.extensionsRequired.indexOf(this.name)>=0)throw Error(`THREE.GLTFLoader: setKTX2Loader must be called before loading KTX2 textures`);return null}return t.loadTextureImage(e,i.source,a)}},il=class{constructor(e){this.parser=e,this.name=Q.EXT_TEXTURE_WEBP}loadTexture(e){let t=this.name,n=this.parser,r=n.json,i=r.textures[e];if(!i.extensions||!i.extensions[t])return null;let a=i.extensions[t],o=r.images[a.source],s=n.textureLoader;if(o.uri){let e=n.options.manager.getHandler(o.uri);e!==null&&(s=e)}return n.loadTextureImage(e,a.source,s)}},al=class{constructor(e){this.parser=e,this.name=Q.EXT_TEXTURE_AVIF}loadTexture(e){let t=this.name,n=this.parser,r=n.json,i=r.textures[e];if(!i.extensions||!i.extensions[t])return null;let a=i.extensions[t],o=r.images[a.source],s=n.textureLoader;if(o.uri){let e=n.options.manager.getHandler(o.uri);e!==null&&(s=e)}return n.loadTextureImage(e,a.source,s)}},ol=class{constructor(e,t){this.name=t,this.parser=e}loadBufferView(e){let t=this.parser.json,n=t.bufferViews[e];if(n.extensions&&n.extensions[this.name]){let e=n.extensions[this.name],r=this.parser.getDependency(`buffer`,e.buffer),i=this.parser.options.meshoptDecoder;if(!i||!i.supported){if(t.extensionsRequired&&t.extensionsRequired.indexOf(this.name)>=0)throw Error(`THREE.GLTFLoader: setMeshoptDecoder must be called before loading compressed files`);return null}return r.then(function(t){let n=e.byteOffset||0,r=e.byteLength||0,a=e.count,o=e.byteStride,s=new Uint8Array(t,n,r);return i.decodeGltfBufferAsync?i.decodeGltfBufferAsync(a,o,s,e.mode,e.filter).then(function(e){return e.buffer}):i.ready.then(function(){let t=new ArrayBuffer(a*o);return i.decodeGltfBuffer(new Uint8Array(t),a,o,s,e.mode,e.filter),t})})}return null}},sl=class{constructor(e){this.name=Q.EXT_MESH_GPU_INSTANCING,this.parser=e}createNodeMesh(e){let t=this.parser.json,n=t.nodes[e];if(!n.extensions||!n.extensions[this.name]||n.mesh===void 0)return null;let r=t.meshes[n.mesh];for(let e of r.primitives)if(e.mode!==eu.TRIANGLES&&e.mode!==eu.TRIANGLE_STRIP&&e.mode!==eu.TRIANGLE_FAN&&e.mode!==void 0)return null;let i=n.extensions[this.name].attributes,a=[],o={};for(let e in i)a.push(this.parser.getDependency(`accessor`,i[e]).then(t=>(o[e]=t,o[e])));return a.length<1?null:(a.push(this.parser.createNodeMesh(e)),Promise.all(a).then(e=>{let t=e.pop(),n=t.isGroup?t.children:[t],r=e[0].count,i=[];for(let e of n){let t=new j,n=new J,a=new b,s=new J(1,1,1),c=new m(e.geometry,e.material,r);for(let e=0;e<r;e++)o.TRANSLATION&&n.fromBufferAttribute(o.TRANSLATION,e),o.ROTATION&&a.fromBufferAttribute(o.ROTATION,e),o.SCALE&&s.fromBufferAttribute(o.SCALE,e),c.setMatrixAt(e,t.compose(n,a,s));let u=null;for(let e in o)if(e===`_COLOR_0`){let t=o[e];c.instanceColor=new U(t.array,t.itemSize,t.normalized)}else if(e!==`TRANSLATION`&&e!==`ROTATION`&&e!==`SCALE`){if(u===null){let e=c.geometry;u=new lt,u.name=e.name;for(let t in e.attributes)u.setAttribute(t,e.attributes[t]);for(let t in e.morphAttributes)u.morphAttributes[t]=e.morphAttributes[t];e.index!==null&&u.setIndex(e.index),u.morphTargetsRelative=e.morphTargetsRelative;for(let t of e.groups)u.addGroup(t.start,t.count,t.materialIndex);e.boundingBox!==null&&(u.boundingBox=e.boundingBox.clone()),e.boundingSphere!==null&&(u.boundingSphere=e.boundingSphere.clone()),u.drawRange.start=e.drawRange.start,u.drawRange.count=e.drawRange.count,u.userData=Object.assign({},e.userData),c.geometry=u}let t=o[e];u.setAttribute(e,new U(t.array,t.itemSize,t.normalized))}l.prototype.copy.call(c,e),this.parser.assignFinalMaterial(c),i.push(c)}return t.isGroup?(t.clear(),t.add(...i),t):i[0]}))}},cl=`glTF`,ll=12,ul={JSON:0x4e4f534a,BIN:5130562},dl=class{constructor(e){this.name=Q.KHR_BINARY_GLTF,this.content=null,this.body=null;let t=new DataView(e,0,ll),n=new TextDecoder;if(this.header={magic:n.decode(new Uint8Array(e.slice(0,4))),version:t.getUint32(4,!0),length:t.getUint32(8,!0)},this.header.magic!==cl)throw Error(`THREE.GLTFLoader: Unsupported glTF-Binary header.`);if(this.header.version<2)throw Error(`THREE.GLTFLoader: Legacy binary file detected.`);let r=this.header.length-ll,i=new DataView(e,ll),a=0;for(;a<r;){let t=i.getUint32(a,!0);a+=4;let r=i.getUint32(a,!0);if(a+=4,r===ul.JSON){let r=new Uint8Array(e,ll+a,t);this.content=n.decode(r)}else if(r===ul.BIN){let n=ll+a;this.body=e.slice(n,n+t)}a+=t}if(this.content===null)throw Error(`THREE.GLTFLoader: JSON content not found.`)}},fl=class{constructor(e,t){if(!t)throw Error(`THREE.GLTFLoader: No DRACOLoader instance provided.`);this.name=Q.KHR_DRACO_MESH_COMPRESSION,this.json=e,this.dracoLoader=t,this.dracoLoader.preload()}decodePrimitive(e,t){let n=this.json,r=this.dracoLoader,i=e.extensions[this.name].bufferView,a=e.extensions[this.name].attributes,o={},s={},c={};for(let e in a){let t=au[e]||e.toLowerCase();o[t]=a[e]}for(let t in e.attributes){let r=au[t]||t.toLowerCase();if(a[t]!==void 0){let i=n.accessors[e.attributes[t]];c[r]=tu[i.componentType].name,s[r]=i.normalized===!0}}return t.getDependency(`bufferView`,i).then(function(e){return new Promise(function(t,n){r.decodeDracoFile(e,function(e){for(let t in e.attributes){let n=e.attributes[t],r=s[t];r!==void 0&&(n.normalized=r)}t(e)},o,c,tn,n)})})}},pl=class{constructor(){this.name=Q.KHR_TEXTURE_TRANSFORM}extendTexture(e,t){if((t.texCoord===void 0||t.texCoord===e.channel)&&t.offset===void 0&&t.rotation===void 0&&t.scale===void 0)return e;if(e=e.clone(),t.texCoord!==void 0&&(e.channel=t.texCoord),t.offset!==void 0&&e.offset.fromArray(t.offset),t.rotation!==void 0&&(e.rotation=t.rotation),t.scale!==void 0&&e.repeat.fromArray(t.scale),t.rotation!==void 0){let t=Math.cos(e.rotation),n=Math.sin(e.rotation);e.matrix.set(e.repeat.x*t,e.repeat.y*n,e.offset.x,-e.repeat.x*n,e.repeat.y*t,e.offset.y,0,0,1),e.matrixAutoUpdate=!1}return e.needsUpdate=!0,e}},ml=class{constructor(){this.name=Q.KHR_MESH_QUANTIZATION}},hl=class extends I{constructor(e,t,n,r){super(e,t,n,r)}copySampleValue_(e){let t=this.resultBuffer,n=this.sampleValues,r=this.valueSize,i=e*r*3+r;for(let e=0;e!==r;e++)t[e]=n[i+e];return t}interpolate_(e,t,n,r){let i=this.resultBuffer,a=this.sampleValues,o=this.valueSize,s=o*2,c=o*3,l=r-t,u=(n-t)/l,d=u*u,f=d*u,p=e*c,m=p-c,h=-2*f+3*d,g=f-d,_=1-h,v=g-d+u;for(let e=0;e!==o;e++){let t=a[m+e+o],n=a[m+e+s]*l,r=a[p+e+o],c=a[p+e]*l;i[e]=_*t+v*n+h*r+g*c}return i}},gl=new b,_l=class extends hl{interpolate_(e,t,n,r){let i=super.interpolate_(e,t,n,r);return gl.fromArray(i).normalize().toArray(i),i}},eu={FLOAT:5126,FLOAT_MAT3:35675,FLOAT_MAT4:35676,FLOAT_VEC2:35664,FLOAT_VEC3:35665,FLOAT_VEC4:35666,LINEAR:9729,REPEAT:10497,SAMPLER_2D:35678,POINTS:0,LINES:1,LINE_LOOP:2,LINE_STRIP:3,TRIANGLES:4,TRIANGLE_STRIP:5,TRIANGLE_FAN:6,UNSIGNED_BYTE:5121,UNSIGNED_SHORT:5123},tu={5120:Int8Array,5121:Uint8Array,5122:Int16Array,5123:Uint16Array,5125:Uint32Array,5126:Float32Array},nu={9728:n,9729:rt,9984:A,9985:ht,9986:cn,9987:pe},ru={33071:K,33648:r,10497:c},iu={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16},au={POSITION:`position`,NORMAL:`normal`,TANGENT:`tangent`,TEXCOORD_0:`uv`,TEXCOORD_1:`uv1`,TEXCOORD_2:`uv2`,TEXCOORD_3:`uv3`,COLOR_0:`color`,WEIGHTS_0:`skinWeight`,JOINTS_0:`skinIndex`},ou={scale:`scale`,translation:`position`,rotation:`quaternion`,weights:`morphTargetInfluences`},su={CUBICSPLINE:void 0,LINEAR:ue,STEP:ce},cu={OPAQUE:`OPAQUE`,MASK:`MASK`,BLEND:`BLEND`};function lu(e){return e.DefaultMaterial===void 0&&(e.DefaultMaterial=new ln({color:0xffffff,emissive:0,metalness:1,roughness:1,transparent:!1,depthTest:!0,side:0})),e.DefaultMaterial}function uu(e,t,n){for(let r in n.extensions)e[r]===void 0&&(t.userData.gltfExtensions=t.userData.gltfExtensions||{},t.userData.gltfExtensions[r]=n.extensions[r])}function du(e,t){t.extras!==void 0&&(typeof t.extras==`object`?Object.assign(e.userData,t.extras):console.warn(`THREE.GLTFLoader: Ignoring primitive type .extras, `+t.extras))}function fu(e,t){if(e.updateMorphTargets(),t.weights!==void 0)for(let n=0,r=t.weights.length;n<r;n++)e.morphTargetInfluences[n]=t.weights[n];if(t.extras&&Array.isArray(t.extras.targetNames)){let n=t.extras.targetNames;if(e.morphTargetInfluences.length===n.length){e.morphTargetDictionary={};for(let t=0,r=n.length;t<r;t++)e.morphTargetDictionary[n[t]]=t}else console.warn(`THREE.GLTFLoader: Invalid extras.targetNames length. Ignoring names.`)}}function pu(e){let t,n=e.extensions&&e.extensions[Q.KHR_DRACO_MESH_COMPRESSION];if(t=n?`draco:`+n.bufferView+`:`+n.indices+`:`+mu(n.attributes):e.indices+`:`+mu(e.attributes)+`:`+e.mode,e.targets!==void 0)for(let n=0,r=e.targets.length;n<r;n++)t+=`:`+mu(e.targets[n]);return t}function mu(e){let t=``,n=Object.keys(e).sort();for(let r=0,i=n.length;r<i;r++)t+=n[r]+`:`+e[n[r]]+`;`;return t}function hu(e){switch(e){case Int8Array:return 1/127;case Uint8Array:return 1/255;case Int16Array:return 1/32767;case Uint16Array:return 1/65535;default:throw Error(`THREE.GLTFLoader: Unsupported normalized accessor component type.`)}}var gu=new j,_u=class{constructor(e={},t={}){this.json=e,this.extensions={},this.plugins={},this.options=t,this.cache=new oc,this.associations=new Map,this.primitiveCache={},this.nodeCache={},this.meshCache={refs:{},uses:{}},this.cameraCache={refs:{},uses:{}},this.lightCache={refs:{},uses:{}},this.sourceCache={},this.textureCache={},this.nodeNamesUsed=new Map;let n=!1,r=-1,i=!1,a=-1;if(typeof navigator<`u`&&navigator.userAgent!==void 0){let e=navigator.userAgent;n=/^((?!chrome|android).)*safari/i.test(e)===!0;let t=e.match(/Version\/(\d+)/);r=n&&t?parseInt(t[1],10):-1,i=e.indexOf(`Firefox`)>-1,a=i?e.match(/Firefox\/([0-9]+)\./)[1]:-1}this.textureLoader=typeof createImageBitmap>`u`||n&&r<17||i&&a<98?new le(this.options.manager):new g(this.options.manager),this.textureLoader.setPriority(this.options.priority),this.textureLoader.setCache(this.options.cache),this.textureLoader.setCrossOrigin(this.options.crossOrigin),this.textureLoader.setWithCredentials(this.options.withCredentials),this.textureLoader.setRequestHeader(this.options.requestHeader),this.fileLoader=new T(this.options.manager),this.fileLoader.setPriority(this.options.priority),this.fileLoader.setCache(this.options.cache),this.fileLoader.setResponseType(`arraybuffer`),(this.options.withCredentials||this.options.crossOrigin===`use-credentials`)&&this.fileLoader.setWithCredentials(!0)}setExtensions(e){this.extensions=e}setPlugins(e){this.plugins=e}parse(e,t){let n=this,r=this.json,i=this.extensions;this.cache.removeAll(),this.nodeCache={},this._invokeAll(function(e){return e._markDefs&&e._markDefs()}),Promise.all(this._invokeAll(function(e){return e.beforeRoot&&e.beforeRoot()})).then(function(){return Promise.all([n.getDependencies(`scene`),n.getDependencies(`animation`),n.getDependencies(`camera`)])}).then(function(t){let a={scene:t[0][r.scene||0],scenes:t[0],animations:t[1],cameras:t[2],asset:r.asset,parser:n,userData:{}};return uu(i,a,r),du(a,r),Promise.all(n._invokeAll(function(e){return e.afterRoot&&e.afterRoot(a)})).then(function(){for(let e of a.scenes)e.updateMatrixWorld();e(a)})}).catch(t)}_markDefs(){let e=this.json.nodes||[],t=this.json.skins||[],n=this.json.meshes||[];for(let n=0,r=t.length;n<r;n++){let r=t[n].joints;for(let t=0,n=r.length;t<n;t++)e[r[t]].isBone=!0}for(let t=0,r=e.length;t<r;t++){let r=e[t];r.mesh!==void 0&&(this._addNodeRef(this.meshCache,r.mesh),r.skin!==void 0&&(n[r.mesh].isSkinnedMesh=!0)),r.camera!==void 0&&this._addNodeRef(this.cameraCache,r.camera)}}_addNodeRef(e,t){t!==void 0&&(e.refs[t]===void 0&&(e.refs[t]=e.uses[t]=0),e.refs[t]++)}_getNodeRef(e,t,n){if(e.refs[t]<=1)return n;let r=n.clone(),i=(e,t)=>{let n=this.associations.get(e);n!=null&&this.associations.set(t,n);for(let[n,r]of e.children.entries())i(r,t.children[n])};return i(n,r),r.name+=`_instance_`+e.uses[t]++,r}_invokeOne(e){let t=Object.values(this.plugins);t.push(this);for(let n=0;n<t.length;n++){let r=e(t[n]);if(r)return r}return null}_invokeAll(e){let t=Object.values(this.plugins);t.unshift(this);let n=[];for(let r=0;r<t.length;r++){let i=e(t[r]);i&&n.push(i)}return n}getDependency(e,t){let n=e+`:`+t,r=this.cache.get(n);if(!r){switch(e){case`scene`:r=this.loadScene(t);break;case`node`:r=this._invokeOne(function(e){return e.loadNode&&e.loadNode(t)});break;case`mesh`:r=this._invokeOne(function(e){return e.loadMesh&&e.loadMesh(t)});break;case`accessor`:r=this.loadAccessor(t);break;case`bufferView`:r=this._invokeOne(function(e){return e.loadBufferView&&e.loadBufferView(t)});break;case`buffer`:r=this.loadBuffer(t);break;case`material`:r=this._invokeOne(function(e){return e.loadMaterial&&e.loadMaterial(t)});break;case`texture`:r=this._invokeOne(function(e){return e.loadTexture&&e.loadTexture(t)});break;case`skin`:r=this.loadSkin(t);break;case`animation`:r=this._invokeOne(function(e){return e.loadAnimation&&e.loadAnimation(t)});break;case`camera`:r=this.loadCamera(t);break;default:if(!(r=this._invokeOne(function(n){return n!=this&&n.getDependency&&n.getDependency(e,t)})))throw Error(`Unknown type: `+e)}this.cache.add(n,r)}return r}getDependencies(e){let t=this.cache.get(e);if(!t){let n=this,r=this.json[e+(e===`mesh`?`es`:`s`)]||[];t=Promise.all(r.map(function(t,r){return n.getDependency(e,r)})),this.cache.add(e,t)}return t}loadBuffer(e){let t=this.json.buffers[e],n=this.fileLoader;if(t.type&&t.type!==`arraybuffer`)throw Error(`THREE.GLTFLoader: `+t.type+` buffer type is not supported.`);if(t.uri===void 0&&e===0)return Promise.resolve(this.extensions[Q.KHR_BINARY_GLTF].body);let r=this.options;return new Promise(function(e,i){n.load(ut.resolveURL(t.uri,r.path),e,void 0,function(){i(Error(`THREE.GLTFLoader: Failed to load buffer "`+t.uri+`".`))})})}loadBufferView(e){let t=this.json.bufferViews[e];return this.getDependency(`buffer`,t.buffer).then(function(e){let n=t.byteLength||0,r=t.byteOffset||0;return e.slice(r,r+n)})}loadAccessor(e){let t=this,n=this.json,r=this.json.accessors[e];if(r.bufferView===void 0&&r.sparse===void 0){let e=iu[r.type],t=tu[r.componentType],n=r.normalized===!0,i=new t(r.count*e);return Promise.resolve(new z(i,e,n))}let i=[];return r.bufferView===void 0?i.push(null):i.push(this.getDependency(`bufferView`,r.bufferView)),r.sparse!==void 0&&(i.push(this.getDependency(`bufferView`,r.sparse.indices.bufferView)),i.push(this.getDependency(`bufferView`,r.sparse.values.bufferView))),Promise.all(i).then(function(e){let i=e[0],a=iu[r.type],o=tu[r.componentType],s=o.BYTES_PER_ELEMENT,c=s*a,l=r.byteOffset||0,u=r.bufferView===void 0?void 0:n.bufferViews[r.bufferView].byteStride,d=r.normalized===!0,f,p;if(u&&u!==c){let e=Math.floor(l/u),n=`InterleavedBuffer:`+r.bufferView+`:`+r.componentType+`:`+e+`:`+r.count,c=t.cache.get(n);c||(f=new o(i,e*u,r.count*u/s),c=new gt(f,u/s),t.cache.add(n,c)),p=new ee(c,a,l%u/s,d)}else f=i===null?new o(r.count*a):new o(i,l,r.count*a),p=new z(f,a,d);if(r.sparse!==void 0){let t=iu.SCALAR,n=tu[r.sparse.indices.componentType],s=r.sparse.indices.byteOffset||0,c=r.sparse.values.byteOffset||0,l=new n(e[1],s,r.sparse.count*t),u=new o(e[2],c,r.sparse.count*a);i!==null&&(p=new z(p.array.slice(),p.itemSize,p.normalized)),p.normalized=!1;for(let e=0,t=l.length;e<t;e++){let t=l[e];if(p.setX(t,u[e*a]),a>=2&&p.setY(t,u[e*a+1]),a>=3&&p.setZ(t,u[e*a+2]),a>=4&&p.setW(t,u[e*a+3]),a>=5)throw Error(`THREE.GLTFLoader: Unsupported itemSize in sparse BufferAttribute.`)}p.normalized=d}return p})}loadTexture(e){let t=this.json,n=this.options,r=t.textures[e].source,i=t.images[r],a=this.textureLoader;if(i.uri){let e=n.manager.getHandler(i.uri);e!==null&&(a=e)}return this.loadTextureImage(e,r,a)}loadTextureImage(e,t,n){let r=this,i=this.json,a=i.textures[e],o=i.images[t],s=(o.uri||o.bufferView)+`:`+a.sampler;if(this.textureCache[s])return this.textureCache[s];let c=this.loadImageSource(t,n).then(function(t){t.flipY=!1,t.name=a.name||o.name||``,t.name===``&&typeof o.uri==`string`&&o.uri.startsWith(`data:image/`)===!1&&(t.name=o.uri);let n=(i.samplers||{})[a.sampler]||{};return t.magFilter=nu[n.magFilter]||1006,t.minFilter=nu[n.minFilter]||1008,t.wrapS=ru[n.wrapS]||1e3,t.wrapT=ru[n.wrapT]||1e3,t.generateMipmaps=!t.isCompressedTexture&&t.minFilter!==1003&&t.minFilter!==1006,r.associations.set(t,{textures:e}),t}).catch(function(){return null});return this.textureCache[s]=c,c}loadImageSource(e,t){let n=this,r=this.json,i=this.options;if(this.sourceCache[e]!==void 0)return this.sourceCache[e].then(e=>e.clone());let a=r.images[e],o=self.URL||self.webkitURL,s=a.uri||``,c=!1,l;if(t.isKTX2Loader===!0&&a.bufferView!==void 0)l=n.getDependency(`bufferView`,a.bufferView).then(function(e){return new Promise(function(n,r){t.parse(e,n,r)})});else{if(a.bufferView!==void 0)s=n.getDependency(`bufferView`,a.bufferView).then(function(e){c=!0;let t=new Blob([e],{type:a.mimeType});return s=o.createObjectURL(t)});else if(a.uri===void 0)throw Error(`THREE.GLTFLoader: Image `+e+` is missing URI and bufferView`);l=Promise.resolve(s).then(function(e){return new Promise(function(n,r){let a=n;t.isImageBitmapLoader===!0&&(a=function(e){let t=new x(e);t.needsUpdate=!0,n(t)}),t.load(ut.resolveURL(e,i.path),a,void 0,r)})})}let u=l.then(function(e){var t;return c===!0&&o.revokeObjectURL(s),du(e,a),e.userData.mimeType=a.mimeType||((t=a.uri).search(/\.jpe?g($|\?)/i)>0||t.search(/^data\:image\/jpeg/)===0?`image/jpeg`:t.search(/\.webp($|\?)/i)>0||t.search(/^data\:image\/webp/)===0?`image/webp`:t.search(/\.ktx2($|\?)/i)>0||t.search(/^data\:image\/ktx2/)===0?`image/ktx2`:`image/png`),e}).catch(function(e){throw console.error(`THREE.GLTFLoader: Couldn't load texture`,s),e});return this.sourceCache[e]=u,u}assignTexture(e,t,n,r){let i=this;return this.getDependency(`texture`,n.index).then(function(a){if(!a)return null;if(n.texCoord!==void 0&&n.texCoord>0&&(a=a.clone(),a.channel=n.texCoord),i.extensions[Q.KHR_TEXTURE_TRANSFORM]){let e=n.extensions===void 0?void 0:n.extensions[Q.KHR_TEXTURE_TRANSFORM];if(e){let t=i.associations.get(a);a=i.extensions[Q.KHR_TEXTURE_TRANSFORM].extendTexture(a,e),i.associations.set(a,t)}}return r!==void 0&&(a.colorSpace=r),e[t]=a,a})}assignFinalMaterial(e){let t=e.geometry,n=e.material,r=t.attributes.tangent===void 0,i=t.attributes.color!==void 0,a=t.attributes.normal===void 0;if(e.isPoints){let e=`PointsMaterial:`+n.uuid,t=this.cache.get(e);t||(t=new D,nt.prototype.copy.call(t,n),t.color.copy(n.color),t.map=n.map,t.sizeAttenuation=!1,this.cache.add(e,t)),n=t}else if(e.isLine){let e=`LineBasicMaterial:`+n.uuid,t=this.cache.get(e);t||(t=new nn,nt.prototype.copy.call(t,n),t.color.copy(n.color),t.map=n.map,this.cache.add(e,t)),n=t}if(r||i||a){let e=`ClonedMaterial:`+n.uuid+`:`;r&&(e+=`derivative-tangents:`),i&&(e+=`vertex-colors:`),a&&(e+=`flat-shading:`);let t=this.cache.get(e);t||(t=n.clone(),i&&(t.vertexColors=!0),a&&(t.flatShading=!0),r&&(t.normalScale&&(t.normalScale.y*=-1),t.clearcoatNormalScale&&(t.clearcoatNormalScale.y*=-1)),this.cache.add(e,t),this.associations.set(t,this.associations.get(n))),n=t}e.material=n}getMaterialType(){return ln}loadMaterial(e){let t=this,n=this.json,r=this.extensions,i=n.materials[e],a,o={},s=i.extensions||{},c=[];if(s[Q.KHR_MATERIALS_UNLIT]){let e=r[Q.KHR_MATERIALS_UNLIT];a=e.getMaterialType(),c.push(e.extendParams(o,i,t))}else{let n=i.pbrMetallicRoughness||{};if(o.color=new H(1,1,1),o.opacity=1,Array.isArray(n.baseColorFactor)){let e=n.baseColorFactor;o.color.setRGB(e[0],e[1],e[2],tn),o.opacity=e[3]}n.baseColorTexture!==void 0&&c.push(t.assignTexture(o,`map`,n.baseColorTexture,E)),o.metalness=n.metallicFactor===void 0?1:n.metallicFactor,o.roughness=n.roughnessFactor===void 0?1:n.roughnessFactor,n.metallicRoughnessTexture!==void 0&&(c.push(t.assignTexture(o,`metalnessMap`,n.metallicRoughnessTexture)),c.push(t.assignTexture(o,`roughnessMap`,n.metallicRoughnessTexture))),a=this._invokeOne(function(t){return t.getMaterialType&&t.getMaterialType(e)}),c.push(Promise.all(this._invokeAll(function(t){return t.extendMaterialParams&&t.extendMaterialParams(e,o)})))}i.doubleSided===!0&&(o.side=2);let l=i.alphaMode||cu.OPAQUE;if(l===cu.BLEND?(o.transparent=!0,o.depthWrite=!1):(o.transparent=!1,l===cu.MASK&&(o.alphaTest=i.alphaCutoff===void 0?.5:i.alphaCutoff)),i.normalTexture!==void 0&&a!==fe&&(c.push(t.assignTexture(o,`normalMap`,i.normalTexture)),o.normalScale=new W(1,1),i.normalTexture.scale!==void 0)){let e=i.normalTexture.scale;o.normalScale.set(e,e)}if(i.occlusionTexture!==void 0&&a!==fe&&(c.push(t.assignTexture(o,`aoMap`,i.occlusionTexture)),i.occlusionTexture.strength!==void 0&&(o.aoMapIntensity=i.occlusionTexture.strength)),i.emissiveFactor!==void 0&&a!==fe){let e=i.emissiveFactor;o.emissive=new H().setRGB(e[0],e[1],e[2],tn)}return i.emissiveTexture!==void 0&&a!==fe&&c.push(t.assignTexture(o,`emissiveMap`,i.emissiveTexture,E)),Promise.all(c).then(function(){let n=new a(o);return i.name&&(n.name=i.name),du(n,i),t.associations.set(n,{materials:e}),i.extensions&&uu(r,n,i),n})}createUniqueName(e){let t=p.sanitizeNodeName(e||``);if(this.nodeNamesUsed.has(t)){let e=this.nodeNamesUsed.get(t)+1;return this.nodeNamesUsed.set(t,e),t+`_`+e}return this.nodeNamesUsed.set(t,0),t}loadGeometries(e){let t=this,n=this.extensions,r=this.primitiveCache;function i(e){return n[Q.KHR_DRACO_MESH_COMPRESSION].decodePrimitive(e,t).then(function(n){return ed(n,e,t)})}let a=[];for(let n=0,o=e.length;n<o;n++){let o=e[n],s=pu(o),c=r[s];if(c)a.push(c.promise);else{let e;e=o.extensions&&o.extensions[Q.KHR_DRACO_MESH_COMPRESSION]?i(o):ed(new lt,o,t),o.mode===eu.TRIANGLE_STRIP?e=e.then(e=>nc(e,1)):o.mode===eu.TRIANGLE_FAN&&(e=e.then(e=>nc(e,2))),r[s]={primitive:o,promise:e},a.push(e)}}return Promise.all(a)}loadMesh(e){let t=this,n=this.json,r=this.extensions,a=n.meshes[e],o=a.primitives,c=[];for(let e=0,t=o.length;e<t;e++){let t=o[e].material===void 0?lu(this.cache):this.getDependency(`material`,o[e].material);c.push(t)}return c.push(t.loadGeometries(o)),Promise.all(c).then(async function(n){let c=n.slice(0,n.length-1),l=n[n.length-1],u=[];for(let n=0,d=l.length;n<d;n++){let d=l[n],f=o[n],p,m=c[n];if(f.mode===eu.TRIANGLES||f.mode===eu.TRIANGLE_STRIP||f.mode===eu.TRIANGLE_FAN||f.mode===void 0){let e=a.isSkinnedMesh===!0,t=d.hasAttribute(`skinIndex`)&&d.hasAttribute(`skinWeight`);e&&t===!1&&console.warn(`THREE.GLTFLoader: Missing skinIndex or skinWeight attributes. Skinning disabled.`),p=e&&t?new i(d,m):new M(d,m),p.isSkinnedMesh===!0&&p.normalizeSkinWeights()}else if(f.mode===eu.LINES)p=new en(d,m);else if(f.mode===eu.LINE_STRIP)p=new s(d,m);else if(f.mode===eu.LINE_LOOP)p=new pt(d,m);else if(f.mode===eu.POINTS)p=new ne(d,m);else throw Error(`THREE.GLTFLoader: Primitive mode unsupported: `+f.mode);Object.keys(p.geometry.morphAttributes).length>0&&fu(p,a),p.name=t.createUniqueName(a.name||`mesh_`+e),du(p,a),f.extensions&&uu(r,p,f),t.assignFinalMaterial(p),u.push(p)}for(let n=0,r=u.length;n<r;n++)t.associations.set(u[n],{meshes:e,primitives:n});if(u.length===1)return a.extensions&&uu(r,u[0],a),u[0];let d=new B;a.extensions&&uu(r,d,a),t.associations.set(d,{meshes:e});for(let e=0,t=u.length;e<t;e++)d.add(u[e]);return d})}loadCamera(e){let t,n=this.json.cameras[e],r=n[n.type];if(!r)console.warn(`THREE.GLTFLoader: Missing camera parameters.`);else return n.type===`perspective`?t=new ct(q.radToDeg(r.yfov),r.aspectRatio||1,r.znear||1,r.zfar||2e6):n.type===`orthographic`&&(t=new re(-r.xmag,r.xmag,r.ymag,-r.ymag,r.znear,r.zfar)),n.name&&(t.name=this.createUniqueName(n.name)),du(t,n),Promise.resolve(t)}loadSkin(e){let t=this.json.skins[e],n=[];for(let e=0,r=t.joints.length;e<r;e++)n.push(this._loadNodeShallow(t.joints[e]));return t.inverseBindMatrices===void 0?n.push(null):n.push(this.getDependency(`accessor`,t.inverseBindMatrices)),Promise.all(n).then(function(e){let n=e.pop(),r=[],i=[];for(let a=0,o=e.length;a<o;a++){let o=e[a];if(o){r.push(o);let e=new j;n!==null&&e.fromArray(n.array,a*16),i.push(e)}else console.warn(`THREE.GLTFLoader: Joint "%s" could not be found.`,t.joints[a])}return new dn(r,i)})}loadAnimation(e){let t=this.json,n=this,r=t.animations[e],i=r.name?r.name:`animation_`+e,a=[],o=[],s=[],c=[],l=[];for(let e=0,t=r.channels.length;e<t;e++){let t=r.channels[e],n=r.samplers[t.sampler],i=t.target,u=i.node,d=r.parameters===void 0?n.input:r.parameters[n.input],f=r.parameters===void 0?n.output:r.parameters[n.output];i.node!==void 0&&(a.push(this.getDependency(`node`,u)),o.push(this.getDependency(`accessor`,d)),s.push(this.getDependency(`accessor`,f)),c.push(n),l.push(i))}return Promise.all([Promise.all(a),Promise.all(o),Promise.all(s),Promise.all(c),Promise.all(l)]).then(function(e){let t=e[0],a=e[1],o=e[2],s=e[3],c=e[4],l=[];for(let e=0,r=t.length;e<r;e++){let r=t[e],i=a[e],u=o[e],d=s[e],f=c[e];if(r===void 0)continue;r.updateMatrix&&r.updateMatrix();let p=n._createAnimationTracks(r,i,u,d,f);if(p)for(let e=0;e<p.length;e++)l.push(p[e])}let u=new ft(i,void 0,l);return du(u,r),u})}createNodeMesh(e){let t=this.json,n=this,r=t.nodes[e];return r.mesh===void 0?null:n.getDependency(`mesh`,r.mesh).then(function(e){let t=n._getNodeRef(n.meshCache,r.mesh,e);return r.weights!==void 0&&t.traverse(function(e){if(e.isMesh)for(let t=0,n=r.weights.length;t<n;t++)e.morphTargetInfluences[t]=r.weights[t]}),t})}loadNode(e){let t=this.json,n=this,r=t.nodes[e],i=n._loadNodeShallow(e),a=[],o=r.children||[];for(let e=0,t=o.length;e<t;e++)a.push(n.getDependency(`node`,o[e]));let s=r.skin===void 0?Promise.resolve(null):n.getDependency(`skin`,r.skin);return Promise.all([i,Promise.all(a),s]).then(function(e){let t=e[0],n=e[1],r=e[2];r!==null&&t.traverse(function(e){e.isSkinnedMesh&&e.bind(r,gu)});for(let e=0,r=n.length;e<r;e++)t.add(n[e]);if(t.userData.pivot!==void 0&&n.length>0){let e=t.userData.pivot,r=n[0];t.pivot=new J().fromArray(e),t.position.x-=e[0],t.position.y-=e[1],t.position.z-=e[2],r.position.set(0,0,0),delete t.userData.pivot}return t})}_loadNodeShallow(e){let t=this.json,n=this.extensions,r=this;if(this.nodeCache[e]!==void 0)return this.nodeCache[e];let i=t.nodes[e],a=i.name?r.createUniqueName(i.name):``,o=[],s=r._invokeOne(function(t){return t.createNodeMesh&&t.createNodeMesh(e)});return s&&o.push(s),i.camera!==void 0&&o.push(r.getDependency(`camera`,i.camera).then(function(e){return r._getNodeRef(r.cameraCache,i.camera,e)})),r._invokeAll(function(t){return t.createNodeAttachment&&t.createNodeAttachment(e)}).forEach(function(e){o.push(e)}),this.nodeCache[e]=Promise.all(o).then(function(t){let o;if((o=i.isBone===!0?new L:t.length>1?new B:t.length===1?t[0]:new l)!==t[0])for(let e=0,n=t.length;e<n;e++)o.add(t[e]);if(i.name&&(o.userData.name=i.name,o.name=a),du(o,i),i.extensions&&uu(n,o,i),i.matrix!==void 0){let e=new j;e.fromArray(i.matrix),o.applyMatrix4(e)}else i.translation!==void 0&&o.position.fromArray(i.translation),i.rotation!==void 0&&o.quaternion.fromArray(i.rotation),i.scale!==void 0&&o.scale.fromArray(i.scale);if(!r.associations.has(o))r.associations.set(o,{});else if(i.mesh!==void 0&&r.meshCache.refs[i.mesh]>1){let e=r.associations.get(o);r.associations.set(o,{...e})}return r.associations.get(o).nodes=e,o}),this.nodeCache[e]}loadScene(e){let t=this.extensions,n=this.json.scenes[e],r=this,i=new B;n.name&&(i.name=r.createUniqueName(n.name)),du(i,n),n.extensions&&uu(t,i,n);let a=n.nodes||[],o=[];for(let e=0,t=a.length;e<t;e++)o.push(r.getDependency(`node`,a[e]));return Promise.all(o).then(function(e){for(let t=0,n=e.length;t<n;t++){let n=e[t];n.parent===null?i.add(n):i.add(rc(n))}return r.associations=(e=>{let t=new Map;for(let[e,n]of r.associations)(e instanceof nt||e instanceof x)&&t.set(e,n);return e.traverse(e=>{let n=r.associations.get(e);n!=null&&t.set(e,n)}),t})(i),i})}_createAnimationTracks(e,t,n,r,i){let a=[],o=e.name?e.name:e.uuid,s=[],c;function l(e){e.morphTargetInfluences&&s.push(e.name?e.name:e.uuid)}switch(ou[i.path]===ou.weights?(l(e),e.isGroup&&e.children.forEach(l)):s.push(o),ou[i.path]){case ou.weights:c=d;break;case ou.rotation:c=C;break;case ou.translation:case ou.scale:c=tt;break;default:c=n.itemSize===1?d:tt}let u=r.interpolation===void 0?ue:su[r.interpolation],f=this._getArrayFromAccessor(n);for(let e=0,n=s.length;e<n;e++){let n=new c(s[e]+`.`+ou[i.path],t.array,f,u);r.interpolation===`CUBICSPLINE`&&this._createCubicSplineTrackInterpolant(n),a.push(n)}return a}_getArrayFromAccessor(e){let t=e.array;if(e.normalized){let e=hu(t.constructor),n=new Float32Array(t.length);for(let r=0,i=t.length;r<i;r++)n[r]=t[r]*e;t=n}return t}_createCubicSplineTrackInterpolant(e){e.createInterpolant=function(e){return new(this instanceof C?_l:hl)(this.times,this.values,this.getValueSize()/3,e)},e.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline=!0}};function ed(e,t,n){let r=t.attributes,i=[];function a(t,r){return n.getDependency(`accessor`,t).then(function(t){e.setAttribute(r,t)})}for(let t in r){let n=au[t]||t.toLowerCase();n in e.attributes||i.push(a(r[t],n))}if(t.indices!==void 0&&!e.index){let r=n.getDependency(`accessor`,t.indices).then(function(t){e.setIndex(t)});i.push(r)}return k.workingColorSpace!==`srgb-linear`&&`COLOR_0`in r&&console.warn(`THREE.GLTFLoader: Converting vertex colors from "srgb-linear" to "${k.workingColorSpace}" not supported.`),du(e,t),function(e,t,n){let r=t.attributes,i=new mt;if(r.POSITION!==void 0){let e=n.json.accessors[r.POSITION],t=e.min,a=e.max;if(t!==void 0&&a!==void 0){if(i.set(new J(t[0],t[1],t[2]),new J(a[0],a[1],a[2])),e.normalized){let t=hu(tu[e.componentType]);i.min.multiplyScalar(t),i.max.multiplyScalar(t)}}else{console.warn(`THREE.GLTFLoader: Missing min/max properties for accessor POSITION.`);return}}else return;let a=t.targets;if(a!==void 0){let e=new J,t=new J;for(let r=0,i=a.length;r<i;r++){let i=a[r];if(i.POSITION!==void 0){let r=n.json.accessors[i.POSITION],a=r.min,o=r.max;if(a!==void 0&&o!==void 0){if(t.setX(Math.max(Math.abs(a[0]),Math.abs(o[0]))),t.setY(Math.max(Math.abs(a[1]),Math.abs(o[1]))),t.setZ(Math.max(Math.abs(a[2]),Math.abs(o[2]))),r.normalized){let e=hu(tu[r.componentType]);t.multiplyScalar(e)}e.max(t)}else console.warn(`THREE.GLTFLoader: Missing min/max properties for accessor POSITION.`)}}i.expandByVector(e)}e.boundingBox=i;let o=new N;i.getCenter(o.center),o.radius=i.min.distanceTo(i.max)/2,e.boundingSphere=o}(e,t,n),Promise.all(i).then(function(){return t.targets===void 0?e:function(e,t,n){let r=!1,i=!1,a=!1;for(let e=0,n=t.length;e<n;e++){let n=t[e];if(n.POSITION!==void 0&&(r=!0),n.NORMAL!==void 0&&(i=!0),n.COLOR_0!==void 0&&(a=!0),r&&i&&a)break}if(!r&&!i&&!a)return Promise.resolve(e);let o=[],s=[],c=[];for(let l=0,u=t.length;l<u;l++){let u=t[l];if(r){let t=u.POSITION===void 0?e.attributes.position:n.getDependency(`accessor`,u.POSITION);o.push(t)}if(i){let t=u.NORMAL===void 0?e.attributes.normal:n.getDependency(`accessor`,u.NORMAL);s.push(t)}if(a){let t=u.COLOR_0===void 0?e.attributes.color:n.getDependency(`accessor`,u.COLOR_0);c.push(t)}}return Promise.all([Promise.all(o),Promise.all(s),Promise.all(c)]).then(function(t){let n=t[0],o=t[1],s=t[2];return r&&(e.morphAttributes.position=n),i&&(e.morphAttributes.normal=o),a&&(e.morphAttributes.color=s),e.morphTargetsRelative=!0,e})}(e,t.targets,n)})}var td=new j,nd=class e{constructor(e){e||={},this.zNear=e.webGL===!0?-1:0,this.zFar=1,this.vertices={near:[new J,new J,new J,new J],far:[new J,new J,new J,new J]},e.projectionMatrix!==void 0&&this.setFromProjectionMatrix(e.projectionMatrix,e.maxFar||1e4),e.reversedDepth===!0&&(this.zNear=1,this.zFar=0)}setFromProjectionMatrix(e,t){let n=this.zNear,r=this.zFar,i=e.elements[11]===0;return td.copy(e).invert(),this.vertices.near[0].set(1,1,n),this.vertices.near[1].set(1,-1,n),this.vertices.near[2].set(-1,-1,n),this.vertices.near[3].set(-1,1,n),this.vertices.near.forEach(function(e){e.applyMatrix4(td)}),this.vertices.far[0].set(1,1,r),this.vertices.far[1].set(1,-1,r),this.vertices.far[2].set(-1,-1,r),this.vertices.far[3].set(-1,1,r),this.vertices.far.forEach(function(e){e.applyMatrix4(td);let n=Math.abs(e.z);i?e.z*=Math.min(t/n,1):e.multiplyScalar(Math.min(t/n,1))}),this.vertices}split(t,n){for(;t.length>n.length;)n.push(new e);n.length=t.length;let r=this.vertices.near[0].z,i=this.vertices.far[0].z;for(let e=0;e<t.length;e++){let a=n[e];if(e===0)for(let e=0;e<4;e++)a.vertices.near[e].copy(this.vertices.near[e]);else{let n=(t[e-1]*i-r)/(i-r);for(let e=0;e<4;e++)a.vertices.near[e].lerpVectors(this.vertices.near[e],this.vertices.far[e],n)}if(e===t.length-1)for(let e=0;e<4;e++)a.vertices.far[e].copy(this.vertices.far[e]);else{let n=(t[e]*i-r)/(i-r);for(let e=0;e<4;e++)a.vertices.far[e].lerpVectors(this.vertices.near[e],this.vertices.far[e],n)}}}toSpace(e,t){for(let n=0;n<4;n++)t.vertices.near[n].copy(this.vertices.near[n]).applyMatrix4(e),t.vertices.far[n].copy(this.vertices.far[n]).applyMatrix4(e)}},rd={lights_fragment_begin:`
vec3 geometryPosition = - vViewPosition;
vec3 geometryNormal = normal;
vec3 geometryViewDir = ( isOrthographic ) ? vec3( 0, 0, 1 ) : normalize( vViewPosition );

vec3 geometryClearcoatNormal = vec3( 0.0 );

#ifdef USE_CLEARCOAT

	geometryClearcoatNormal = clearcoatNormal;

#endif

#ifdef USE_IRIDESCENCE

	float dotNVi = saturate( dot( normal, geometryViewDir ) );

	if ( material.iridescenceThickness == 0.0 ) {

		material.iridescence = 0.0;

	} else {

		material.iridescence = saturate( material.iridescence );

	}

	if ( material.iridescence > 0.0 ) {

		vec3 iridescenceFresnelDielectric = evalIridescence( 1.0, material.iridescenceIOR, dotNVi, material.iridescenceThickness, material.specularColor );
		vec3 iridescenceFresnelMetallic = evalIridescence( 1.0, material.iridescenceIOR, dotNVi, material.iridescenceThickness, material.diffuseColor );

		material.iridescenceFresnel = mix( iridescenceFresnelDielectric, iridescenceFresnelMetallic, material.metalness );

		// Iridescence F0 approximation
		material.iridescenceF0Dielectric = Schlick_to_F0( iridescenceFresnelDielectric, 1.0, dotNVi );
		material.iridescenceF0Metallic = Schlick_to_F0( iridescenceFresnelMetallic, 1.0, dotNVi );

	}

#endif

#ifdef STANDARD

	float dotNVms = saturate( dot( geometryNormal, geometryViewDir ) );

	material.dfg = textureLod( dfgLUT, vec2( material.roughness, dotNVms ), 0.0 ).rg;

	#if ( NUM_SUN_LIGHTS > 0 || NUM_DIR_LIGHTS > 0 || NUM_POINT_LIGHTS > 0 || NUM_SPOT_LIGHTS > 0 )

		// Multi-scattering energy compensation for direct lighting
		// Based on "Practical Multiple Scattering Compensation for Microfacet Models"
		// https://blog.selfshadow.com/publications/turquin/ms_comp_final.pdf

		// Energy of the single-scattering lobe in a white furnace ( F0 = F90 = 1 )
		float EssMs = material.dfg.x + material.dfg.y;

		// Compensate for the energy lost to multiple scattering, tinting the added term by F0 ( equation 16 )
		material.multiScatteringCompensation = 1.0 + material.specularColorBlended * ( 1.0 / EssMs - 1.0 );

	#endif

#endif

IncidentLight directLight;

#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )

	PointLight pointLight;
	#if defined( USE_SHADOWMAP ) && NUM_POINT_LIGHT_SHADOWS > 0
	PointLightShadow pointLightShadow;
	#endif

	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {

		pointLight = pointLights[ i ];

		getPointLightInfo( pointLight, geometryPosition, directLight );

		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_POINT_LIGHT_SHADOWS ) && ( defined( SHADOWMAP_TYPE_PCF ) || defined( SHADOWMAP_TYPE_BASIC ) )
		pointLightShadow = pointLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getPointShadow( pointShadowMap[ i ], pointLightShadow.shadowMapSize, pointLightShadow.shadowIntensity, pointLightShadow.shadowBias, pointLightShadow.shadowRadius, vPointShadowCoord[ i ], pointLightShadow.shadowCameraNear, pointLightShadow.shadowCameraFar ) : 1.0;

		#endif

		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

	}
	#pragma unroll_loop_end

#endif

#if ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )

	SpotLight spotLight;
 	vec4 spotColor;
	vec3 spotLightCoord;
	bool inSpotLightMap;

	#if defined( USE_SHADOWMAP ) && NUM_SPOT_LIGHT_SHADOWS > 0
	SpotLightShadow spotLightShadow;
	#endif

	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_SPOT_LIGHTS; i ++ ) {

		spotLight = spotLights[ i ];

		getSpotLightInfo( spotLight, geometryPosition, directLight );

  		// spot lights are ordered [shadows with maps, shadows without maps, maps without shadows, none]
		#if ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS_WITH_MAPS )
		#define SPOT_LIGHT_MAP_INDEX UNROLLED_LOOP_INDEX
		#elif ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS )
		#define SPOT_LIGHT_MAP_INDEX NUM_SPOT_LIGHT_MAPS
		#else
		#define SPOT_LIGHT_MAP_INDEX ( UNROLLED_LOOP_INDEX - NUM_SPOT_LIGHT_SHADOWS + NUM_SPOT_LIGHT_SHADOWS_WITH_MAPS )
		#endif
		#if ( SPOT_LIGHT_MAP_INDEX < NUM_SPOT_LIGHT_MAPS )
			spotLightCoord = vSpotLightCoord[ i ].xyz / vSpotLightCoord[ i ].w;
			inSpotLightMap = all( lessThan( abs( spotLightCoord * 2. - 1. ), vec3( 1.0 ) ) );
			spotColor = texture2D( spotLightMap[ SPOT_LIGHT_MAP_INDEX ], spotLightCoord.xy );
			directLight.color = inSpotLightMap ? directLight.color * spotColor.rgb : directLight.color;
		#endif
		#undef SPOT_LIGHT_MAP_INDEX

		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS )
		spotLightShadow = spotLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( spotShadowMap[ i ], spotLightShadow.shadowMapSize, spotLightShadow.shadowIntensity, spotLightShadow.shadowBias, spotLightShadow.shadowRadius, vSpotLightCoord[ i ] ) : 1.0;

		#endif

		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

	}
	#pragma unroll_loop_end

#endif

#if ( NUM_SUN_LIGHTS > 0 ) && defined( RE_Direct )

	SunLight sunLight;
	#if defined( USE_SHADOWMAP ) && NUM_SUN_LIGHT_SHADOWS > 0
	SunLightShadow sunLightShadow;
	#endif

	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_SUN_LIGHTS; i ++ ) {

		sunLight = sunLights[ i ];

		getSunLightInfo( sunLight, directLight );

		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_SUN_LIGHT_SHADOWS )
		sunLightShadow = sunLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getSunShadow( sunShadowMap[ i ], sunLightShadow, UNROLLED_LOOP_INDEX ) : 1.0;
		#endif

		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

	}
	#pragma unroll_loop_end

#endif

#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct ) && defined( USE_CSM ) && defined( CSM_CASCADES )

	DirectionalLight directionalLight;
	float linearDepth = (vViewPosition.z) / (shadowFar - cameraNear);
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	DirectionalLightShadow directionalLightShadow;
	#endif

	#if defined( USE_SHADOWMAP ) && defined( CSM_FADE )
		vec2 cascade;
		float cascadeCenter;
		float closestEdge;
		float margin;
		float csmx;
		float csmy;

		#pragma unroll_loop_start
		for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {

			directionalLight = directionalLights[ i ];
			getDirectionalLightInfo( directionalLight, directLight );

			#if ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
				// NOTE: Depth gets larger away from the camera.
				// cascade.x is closer, cascade.y is further
				cascade = CSM_cascades[ i ];
				cascadeCenter = ( cascade.x + cascade.y ) / 2.0;
				closestEdge = linearDepth < cascadeCenter ? cascade.x : cascade.y;
				margin = 0.25 * pow( closestEdge, 2.0 );
				csmx = cascade.x - margin / 2.0;
				csmy = cascade.y + margin / 2.0;
				if( linearDepth >= csmx && ( linearDepth < csmy || UNROLLED_LOOP_INDEX == CSM_CASCADES - 1 ) ) {

					float dist = min( linearDepth - csmx, csmy - linearDepth );
					float ratio = clamp( dist / margin, 0.0, 1.0 );

					vec3 prevColor = directLight.color;
					directionalLightShadow = directionalLightShadows[ i ];
					directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;

					bool shouldFadeLastCascade = UNROLLED_LOOP_INDEX == CSM_CASCADES - 1 && linearDepth > cascadeCenter;
					directLight.color = mix( prevColor, directLight.color, shouldFadeLastCascade ? ratio : 1.0 );

					ReflectedLight prevLight = reflectedLight;
					RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

					bool shouldBlend = UNROLLED_LOOP_INDEX != CSM_CASCADES - 1 || UNROLLED_LOOP_INDEX == CSM_CASCADES - 1 && linearDepth < cascadeCenter;
					float blendRatio = shouldBlend ? ratio : 1.0;

					reflectedLight.directDiffuse = mix( prevLight.directDiffuse, reflectedLight.directDiffuse, blendRatio );
					reflectedLight.directSpecular = mix( prevLight.directSpecular, reflectedLight.directSpecular, blendRatio );
					reflectedLight.indirectDiffuse = mix( prevLight.indirectDiffuse, reflectedLight.indirectDiffuse, blendRatio );
					reflectedLight.indirectSpecular = mix( prevLight.indirectSpecular, reflectedLight.indirectSpecular, blendRatio );

				}
			#endif

		}
		#pragma unroll_loop_end
	#elif defined (USE_SHADOWMAP)

		#pragma unroll_loop_start
		for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {

			directionalLight = directionalLights[ i ];
			getDirectionalLightInfo( directionalLight, directLight );

			#if ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )

				directionalLightShadow = directionalLightShadows[ i ];
				if(linearDepth >= CSM_cascades[UNROLLED_LOOP_INDEX].x && linearDepth < CSM_cascades[UNROLLED_LOOP_INDEX].y) directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;

				if(linearDepth >= CSM_cascades[UNROLLED_LOOP_INDEX].x && (linearDepth < CSM_cascades[UNROLLED_LOOP_INDEX].y || UNROLLED_LOOP_INDEX == CSM_CASCADES - 1)) RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

			#endif

		}
		#pragma unroll_loop_end

	#elif ( NUM_DIR_LIGHT_SHADOWS > 0 )
		// note: no loop here - all CSM lights are in fact one light only
		getDirectionalLightInfo( directionalLights[0], directLight );
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

	#endif

	#if ( NUM_DIR_LIGHTS > NUM_DIR_LIGHT_SHADOWS)
		// compute the lights not casting shadows (if any)

		#pragma unroll_loop_start
		for ( int i = NUM_DIR_LIGHT_SHADOWS; i < NUM_DIR_LIGHTS; i ++ ) {

			directionalLight = directionalLights[ i ];

			getDirectionalLightInfo( directionalLight, directLight );

			RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

		}
		#pragma unroll_loop_end

	#endif

#endif


#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct ) && !defined( USE_CSM ) && !defined( CSM_CASCADES )

	DirectionalLight directionalLight;
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	DirectionalLightShadow directionalLightShadow;
	#endif

	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {

		directionalLight = directionalLights[ i ];

		getDirectionalLightInfo( directionalLight, directLight );

		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
		directionalLightShadow = directionalLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
		#endif

		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

	}
	#pragma unroll_loop_end

#endif

#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )

	RectAreaLight rectAreaLight;

	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_RECT_AREA_LIGHTS; i ++ ) {

		rectAreaLight = rectAreaLights[ i ];
		RE_Direct_RectArea( rectAreaLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

	}
	#pragma unroll_loop_end

#endif

#if defined( RE_IndirectDiffuse )

	vec3 irradiance = getAmbientLightIrradiance( ambientLightColor );

	#if ( NUM_HEMI_LIGHTS > 0 )

		#pragma unroll_loop_start
		for ( int i = 0; i < NUM_HEMI_LIGHTS; i ++ ) {

			irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );

		}
		#pragma unroll_loop_end

	#endif

	#ifdef USE_LIGHT_PROBES_GRID

		vec3 probeWorldPos = ( ( vec4( geometryPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
		vec3 probeWorldNormal = transformNormalByInverseViewMatrix( geometryNormal, viewMatrix );
		irradiance += getLightProbeGridIrradiance( probeWorldPos, probeWorldNormal );

	#endif

#endif

#if defined( RE_IndirectSpecular )

	// Same lookups as the environment map in lights_fragment_maps
	#ifdef USE_ANISOTROPY

		vec3 radianceNormal = getAnisotropyBentNormal( geometryViewDir, geometryNormal, material.roughness, material.anisotropyB, material.anisotropy );

	#else

		vec3 radianceNormal = geometryNormal;

	#endif

	vec3 radiance = getIndirectLightRadiance( reflect( - geometryViewDir, radianceNormal ), radianceNormal, material.roughness );

	#ifdef USE_RETROREFLECTION

		radiance = mix( radiance, getIndirectLightRadiance( geometryViewDir, radianceNormal, material.roughness ), saturate( material.retroreflectivity ) );

	#endif

	vec3 clearcoatRadiance = vec3( 0.0 );

	#ifdef USE_CLEARCOAT

		clearcoatRadiance += getIndirectLightRadiance( reflect( - geometryViewDir, geometryClearcoatNormal ), geometryClearcoatNormal, material.clearcoatRoughness );

	#endif

#endif
`,lights_pars_begin:`
#if defined( USE_CSM ) && defined( CSM_CASCADES )
uniform vec2 CSM_cascades[CSM_CASCADES];
uniform float cameraNear;
uniform float shadowFar;
#endif
	`+fn.lights_pars_begin},id=new j,ad=new nd({webGL:!0}),od=new J,sd=new J,cd=new mt,ld=[],ud=[],dd=new j,fd=new j,pd=new J(0,1,0),md=class{constructor(e){this.camera=e.camera,this.parent=e.parent,this.cascades=e.cascades||3,this.maxFar=e.maxFar||1e5,this.mode=e.mode||`practical`,this.shadowMapSize=e.shadowMapSize||2048,this.shadowBias=e.shadowBias||1e-6,this.lightDirection=e.lightDirection||new J(1,-1,1).normalize(),this.lightIntensity=e.lightIntensity||3,this.lightNear=e.lightNear||1,this.lightFar=e.lightFar||2e3,this.lightMargin=e.lightMargin||200,this.customSplitsCallback=e.customSplitsCallback,this.fade=!1,this.mainFrustum=new nd({webGL:!0}),this.frustums=[],this.breaks=[],this.lights=[],this.shaders=new Map,this._createLights(),this.updateFrustums(),this._injectInclude()}_createLights(){for(let e=0;e<this.cascades;e++){let e=new o(0xffffff,this.lightIntensity);e.castShadow=!0,e.shadow.mapSize.width=this.shadowMapSize,e.shadow.mapSize.height=this.shadowMapSize,e.shadow.camera.near=this.lightNear,e.shadow.camera.far=this.lightFar,e.shadow.bias=this.shadowBias,this.parent.add(e),this.parent.add(e.target),this.lights.push(e)}}_initCascades(){let e=this.camera;e.updateProjectionMatrix(),this.mainFrustum.setFromProjectionMatrix(e.projectionMatrix,this.maxFar),this.mainFrustum.split(this.breaks,this.frustums)}_updateShadowBounds(){let e=this.frustums;for(let t=0;t<e.length;t++){let e=this.lights[t].shadow.camera,n=this.frustums[t],r=n.vertices.near,i=n.vertices.far,a=i[0],o;o=a.distanceTo(i[2])>a.distanceTo(r[2])?i[2]:r[2];let s=a.distanceTo(o);if(this.fade){let e=this.camera,t=Math.min(e.far,this.maxFar),r=.25*(n.vertices.far[0].z/(t-e.near))**2*(t-e.near);s+=r}e.left=-s/2,e.right=s/2,e.top=s/2,e.bottom=-s/2,e.updateProjectionMatrix()}}_getBreaks(){let e=this.camera,t=Math.min(e.far,this.maxFar);switch(this.breaks.length=0,this.mode){case`uniform`:n(this.cascades,e.near,t,this.breaks);break;case`logarithmic`:r(this.cascades,e.near,t,this.breaks);break;case`practical`:i(this.cascades,e.near,t,.5,this.breaks);break;case`custom`:this.customSplitsCallback===void 0&&console.error(`CSM: Custom split scheme callback not defined.`),this.customSplitsCallback(this.cascades,e.near,t,this.breaks)}function n(e,t,n,r){for(let i=1;i<e;i++)r.push((t+(n-t)*i/e)/n);r.push(1)}function r(e,t,n,r){for(let i=1;i<e;i++)r.push(t*(n/t)**(i/e)/n);r.push(1)}function i(e,t,i,a,o){ld.length=0,ud.length=0,r(e,t,i,ud),n(e,t,i,ld);for(let t=1;t<e;t++)o.push(q.lerp(ld[t-1],ud[t-1],a));o.push(1)}}update(){let e=this.camera,t=this.frustums;dd.lookAt(sd,this.lightDirection,pd),fd.copy(dd).invert();for(let n=0;n<t.length;n++){let r=this.lights[n],i=r.shadow.camera,a=(i.right-i.left)/this.shadowMapSize,o=(i.top-i.bottom)/this.shadowMapSize;id.multiplyMatrices(fd,e.matrixWorld),t[n].toSpace(id,ad);let s=ad.vertices.near,c=ad.vertices.far;cd.makeEmpty();for(let e=0;e<4;e++)cd.expandByPoint(s[e]),cd.expandByPoint(c[e]);cd.getCenter(od),od.z=cd.max.z+this.lightMargin,od.x=Math.floor(od.x/a)*a,od.y=Math.floor(od.y/o)*o,od.applyMatrix4(dd),r.position.copy(od),r.target.position.copy(od),r.target.position.x+=this.lightDirection.x,r.target.position.y+=this.lightDirection.y,r.target.position.z+=this.lightDirection.z}}_injectInclude(){fn.lights_fragment_begin=rd.lights_fragment_begin,fn.lights_pars_begin=rd.lights_pars_begin}setupMaterial(e){e.defines=e.defines||{},e.defines.USE_CSM=1,e.defines.CSM_CASCADES=this.cascades,this.fade&&(e.defines.CSM_FADE=``);let t=[],n=this,r=this.shaders;e.onBeforeCompile=function(i){let a=Math.min(n.camera.far,n.maxFar);n._getExtendedBreaks(t),i.uniforms.CSM_cascades={value:t},i.uniforms.cameraNear={value:n.camera.near},i.uniforms.shadowFar={value:a},r.set(e,i)},r.set(e,null)}_updateUniforms(){let e=Math.min(this.camera.far,this.maxFar);this.shaders.forEach(function(t,n){if(t!==null){let n=t.uniforms;this._getExtendedBreaks(n.CSM_cascades.value),n.cameraNear.value=this.camera.near,n.shadowFar.value=e}!this.fade&&`CSM_FADE`in n.defines?(delete n.defines.CSM_FADE,n.needsUpdate=!0):this.fade&&!(`CSM_FADE`in n.defines)&&(n.defines.CSM_FADE=``,n.needsUpdate=!0)},this)}_getExtendedBreaks(e){for(;e.length<this.breaks.length;)e.push(new W);e.length=this.breaks.length;for(let t=0;t<this.cascades;t++){let n=this.breaks[t],r=this.breaks[t-1]||0;e[t].x=r,e[t].y=n}}updateFrustums(){this._getBreaks(),this._initCascades(),this._updateShadowBounds(),this._updateUniforms()}remove(){for(let e=0;e<this.lights.length;e++)this.parent.remove(this.lights[e].target),this.parent.remove(this.lights[e])}dispose(){let e=this.shaders;e.forEach(function(e,t){delete t.onBeforeCompile,delete t.defines.USE_CSM,delete t.defines.CSM_CASCADES,delete t.defines.CSM_FADE,e!==null&&(delete e.uniforms.CSM_cascades,delete e.uniforms.cameraNear,delete e.uniforms.shadowFar),t.needsUpdate=!0}),e.clear()}},hd=`
precision highp sampler3D;
uniform sampler3D uLut;
uniform vec3 uSunDir[3];
uniform vec3 uSunTint[3];
uniform vec3 uSunCol[3];     // 各太陽本色（雙色暮光、冰晶、飛星微暈用）
uniform float uSunGain[3];
uniform float uSunFly[3];    // 各太陽的飛星程度 0~1
uniform float uGlow;
uniform float uStars;
uniform mat3 uStarRot;       // 地平座標 → 慣性座標（星空固定在慣性座標，隨行星自轉轉動）
uniform float uCamView;      // 1 = 鏡頭直視（加星空、光學細節、氣輝 ×0.4）；0 = 照明用 cube map
uniform float uNElev, uEMin, uPow;
uniform float uAtmo;         // 大氣密度 0.18~1.0（極寒大氣凝結塌縮）
uniform float uFreeze;       // 深度冰封程度 0~1（星點銳利銀白）
uniform float uIce;          // 懸浮冰晶光學強度 0~1
uniform float uFlyHalo;      // 飛星前向散射微暈開關 0~1
uniform float uEmber;        // 炙烤高空煙雲強度 0~1
uniform float uNight;        // 夜間程度 0~1（煙雲由焦土自下而上照紅）
uniform float uTime;         // 時間 [s]（煙雲與日冕緩動）
uniform float uSunAtmo;      // 巨日日冕流線開關 0~1
uniform float uDual;         // 多星冷暖色溫對比開關 0~1
varying vec3 vDir;
const float PI = 3.14159265;

vec3 skyOne(vec3 d, vec3 s) {
  float es = max(asin(clamp(s.y, -1.0, 1.0)), uEMin);
  float ev = asin(clamp(d.y, -1.0, 1.0));
  vec2 dh = d.xz, sh = s.xz;
  float daz = (dot(dh, dh) < 1e-8 || dot(sh, sh) < 1e-8) ? 0.0 : acos(clamp(dot(normalize(dh), normalize(sh)), -1.0, 1.0));
  float kf = (uNElev - 1.0) * pow(clamp((es - uEMin) / (PI * 0.5 - uEMin), 0.0, 1.0), 1.0 / uPow);
  return texture(uLut, vec3(0.5 + daz / (2.0 * PI), ev / PI + 0.5, (kf + 0.5) / uNElev)).rgb;
}
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) { return vec3(hash13(p), hash13(p + 19.19), hash13(p + 47.7)); }
float hash12(vec2 p) { vec3 a = fract(vec3(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
float vn2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y); }
float fb2_2(vec2 p) { return 0.65 * vn2(p) + 0.35 * vn2(p * 2.13 + 7.3); }
float fb2_3(vec2 p) { return 0.55 * vn2(p) + 0.30 * vn2(p * 2.09 + 7.3) + 0.15 * vn2(p * 4.27 + 15.1); }
// 星星：把天球附近的 3D 格點投影到視線上，以「像素」為單位畫成固定大小的點（半徑 ~0.8 px，不隨解析度或鏡頭變成光斑，
// 也不會小於一個像素而閃爍）。深度冰封大氣變薄時核心更銳利、偏冷峻銀白
vec3 stars(vec3 d) {
  vec3 x = d * 140.0, n = floor(x), acc = vec3(0.0);
  float px = max(length(fwidth(d)) * 0.7, 1e-5);
  float sharp = 1.6 + 0.55 * uFreeze;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 g = n + vec3(i, j, k); float h = hash13(g + 101.0);
    if (h < 0.965) continue;
    vec3 q = g + hash33(g);
    if (abs(length(q) - 140.0) > 0.5) continue;
    float r = length(normalize(q) - d) / px;
    float F = min(pow((h - 0.965) / 0.035 + 1e-4, -0.667), 18.0), t = hash13(g + 7.0);
    vec3 sc = mix(vec3(1.0, 0.72, 0.5), vec3(0.65, 0.8, 1.0), t);
    sc = mix(sc, vec3(0.92, 0.96, 1.0), 0.35 * uFreeze);
    acc += F * exp(-r * r * sharp) * sc;
  }
  return acc * (1.0 + 0.32 * uFreeze);
}
float vn(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fb(vec3 p) { return 0.5 * vn(p) + 0.25 * vn(p * 2.1 + 5.0) + 0.125 * vn(p * 4.3 + 9.0) + 0.0625 * vn(p * 8.7 + 3.0); }
// 銀河：斜跨天空的亮帶，中央有塵埃暗帶
vec3 galaxy(vec3 d) {
  float s = dot(d, normalize(vec3(0.55, 0.45, -0.7))), n = fb(d * 5.0);
  float band = exp(-pow((s + (n - 0.47) * 0.16) / 0.17, 2.0));
  float lane = smoothstep(0.42, 0.62, fb(d * 9.0 + 20.0)) * exp(-pow(s / 0.07, 2.0));
  return mix(vec3(0.55, 0.65, 0.95), vec3(0.95, 0.88, 0.82), band * band) * band * (0.35 + 1.3 * n) * (1.0 - 0.45 * lane);
}
uniform vec4 uDust;        // 近地沙塵：x = 地面消光係數（1/m）、y = 標高（m）、z = 鏡頭高度、w = 染色比例
uniform vec3 uDustTint;
uniform float uKnee;       // 曝光後亮度 1 對應的場景亮度（1 / 曝光）
uniform float uHaze[3];    // 懸浮微粒主導天空的程度 0~1（見 setLook）
uniform float uSunAng[3];  // 視半徑（rad）
uniform vec3 uHazeCol[3];  // 微粒散射光的顏色（亮度 1）
// 太陽很近時的天空：LUT 是點狀太陽、乾淨大氣（Rayleigh 主導，偏藍）。揚塵的 Mie 散射幾乎與波長無關，天空改成陽光本身的
// 顏色（白～淡黃）且更亮；前向散射的日暈由圓盤邊緣算起，寬度隨視半徑變大。遠離太陽的一側微粒散射較弱，留一點藍
vec3 hazy(vec3 c, vec3 d, int i) {
  float th = acos(clamp(dot(d, uSunDir[i]), -1.0, 1.0)), a = uSunAng[i];
  // 貼近地平線時直射光穿過長氣柱被消光，日暈由圓盤露出開始、到仰角 20° 才全亮（自轉每幀 2~5°，太窄會在日出時跳亮）
  float up = smoothstep(-a, 0.35, asin(clamp(uSunDir[i].y, -1.0, 1.0)));
  float au = 10.0 * uSunGain[i] * up * exp(-max(th - a, 0.0) / (2.5 * a + 0.14))   // 10：LUT 在太陽旁的亮度量級（每單位 gain）
    * smoothstep(-0.08, 0.02, d.y);   // 地平線以下是地面反光，日暈不可漏進照明 cube map 的下半球
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return mix(c, uHazeCol[i] * (y * (1.0 + 0.4 * up) + au), uHaze[i] * (1.0 - 0.35 * smoothstep(0.9, 2.4, th)));
}
// 雙色曙光與冷暖交界：單色地球 LUT 在地平線固定偏暖，對藍白星（S3）與橘紅星（S2）同時在低空時，把靠近太陽低空的散射色溫
// 往各恆星本色推移，保留藍星的冷青暮光與橘星的琥珀暮光
vec3 starTint(vec3 d, int i) {
  vec3 base = uSunTint[i];
  if (uDual <= 0.001) return base;
  float low = smoothstep(0.45, -0.05, uSunDir[i].y);
  float nearSun = 0.35 + 0.65 * pow(max(dot(d, uSunDir[i]), 0.0), 2.0);
  vec3 pure = uSunCol[i] / max(dot(uSunCol[i], vec3(0.2126, 0.7152, 0.0722)), 0.25) * dot(base, vec3(0.2126, 0.7152, 0.0722));
  return mix(base, pure, uDual * (0.35 + 0.48 * low) * nearSun);
}
vec3 skyAll(vec3 d) {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    vec3 s = skyOne(d, uSunDir[i]) * starTint(d, i) * uSunGain[i] * uAtmo;
    c += uHaze[i] > 0.0 ? hazy(s, d, i) : s;
  }
  // 太陽周圍的散射光在曝光後遠超過白：對數壓縮（保色相），讓巨日的圓盤從光暈裡分得出來
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722)) / uKnee;
  if (l > 0.5) c *= (0.5 + 0.22 * log(1.0 + (l - 0.5) / 0.22)) / l;
  return c;
}
// 巨日外圍的微弱金色日冕流線（只在鏡頭直視、巨日露出地平線時）
vec3 corona(vec3 d) {
  if (uSunAtmo <= 0.001) return vec3(0.0);
  float hor = smoothstep(-0.01, 0.04, d.y);
  if (hor <= 0.0) return vec3(0.0);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float a = uSunAng[i], big = smoothstep(0.044, 0.095, a);
    if (big <= 0.001) continue;
    vec3 s = uSunDir[i];
    float up = smoothstep(-a, 0.12, s.y);
    if (up <= 0.001) continue;
    float th = acos(clamp(dot(d, s), -1.0, 1.0));
    if (th < a * 0.92 || th > a * 3.0) continue;
    vec3 t1 = normalize(cross(abs(s.y) < 0.98 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), s));
    vec3 t2 = cross(s, t1);
    float phi = atan(dot(d, t2), dot(d, t1));
    float ray = 0.48 + 0.26 * sin(phi * 5.0 + 0.8 + uTime * 0.07)
      + 0.16 * cos(phi * 9.0 - 1.4 - uTime * 0.05) + 0.10 * sin(phi * 15.0 + 2.3);
    ray = pow(clamp(ray, 0.0, 1.0), 1.8);
    float rad = exp(-max(th - a, 0.0) / (a * (0.34 + 0.58 * ray))) * smoothstep(a * 0.95, a * 1.04, th);
    acc += uHazeCol[i] * vec3(1.18, 0.88, 0.52) * (0.34 * uKnee * big * up * uSunAtmo * rad * (0.18 + 1.05 * ray));
  }
  return acc * hor;
}
// 冰晶光學（22° 暈、左右幻日、垂直光柱）＋飛星前向散射微暈（只在鏡頭直視、地平線以上）
vec3 iceAndFly(vec3 d) {
  float hor = smoothstep(-0.02, 0.05, d.y);
  if (hor <= 0.0) return vec3(0.0);
  vec3 acc = vec3(0.0);
  vec2 dh = normalize(d.xz + 1e-6);
  float veil = -1.0;   // 延遲計算：只有真正落在冰晶光學範圍內的像素才取樣雜訊
  for (int i = 0; i < 3; i++) {
    vec3 s = uSunDir[i];
    float el = s.y, up = smoothstep(-0.06, 0.12, el);
    if (up <= 0.001 || uSunGain[i] <= 1e-5) continue;
    float cTh = clamp(dot(d, s), -1.0, 1.0);
    vec3 sc = mix(vec3(1.0), uSunCol[i], 0.72);
    // 1. 飛星高星等前向散射微暈：cos(0.25) ≈ 0.9689，範圍外免算 acos／exp
    if (uFlyHalo > 0.001 && uSunFly[i] > 0.01 && cTh > 0.968) {
      float th = acos(cTh);
      float rel = clamp(uSunGain[i] / 0.0015, 0.25, 1.4);
      float au = (0.48 * exp(-th / 0.014) + 0.11 * exp(-th / 0.052)) * uSunFly[i] * up * uFlyHalo;
      acc += sc * (uKnee * (0.30 + 0.70 * uAtmo) * rel * au);
    }
    // 2. 降溫懸浮冰晶：先以點積快篩是否在 22° 暈、幻日或光柱範圍內，避免全畫面跑三角函數
    if (uIce > 0.001) {
      bool inRing = cTh > 0.80 && cTh < 0.945;
      float dEl = d.y - el;
      float lowSun = smoothstep(0.55, 0.06, el);
      float hCos = (lowSun > 0.001 && dot(s.xz, s.xz) > 1e-6) ? clamp(dot(dh, normalize(s.xz)), -1.0, 1.0) : -1.0;
      bool inDog = lowSun > 0.001 && abs(dEl) < 0.16 && hCos > 0.84 && hCos < 0.96;
      bool inPil = lowSun > 0.001 && dEl > -0.22 && dEl < 0.55 && hCos > 0.996;
      if (!inRing && !inDog && !inPil) continue;
      if (veil < 0.0) {
        vec2 iuv = d.xz / (d.y + 0.24) * 0.55;
        veil = 0.42 + 0.58 * smoothstep(0.28, 0.76, fb2_2(iuv + vec2(uTime * 0.004, -uTime * 0.002)));
      }
      float w = smoothstep(0.0, 0.0007, uSunGain[i]) * (0.32 + 0.68 * clamp(uSunGain[i] / 0.003, 0.0, 1.0)) * up * uIce * veil;
      if (inRing) {
        float th = acos(cTh);
        float innerCut = smoothstep(0.352, 0.379, th);
        vec3 disp = vec3(exp(-pow((th - 0.379) / 0.018, 2.0)),
                         exp(-pow((th - 0.384) / 0.021, 2.0)),
                         exp(-pow((th - 0.390) / 0.025, 2.0))) * innerCut;
        vec3 ring = mix(vec3(disp.g), disp, 0.32);
        float skirt = 0.32 * smoothstep(0.370, 0.392, th) * exp(-max(th - 0.392, 0.0) / 0.065);
        acc += (ring * 0.048 + vec3(skirt * 0.048)) * sc * (uKnee * w);
      }
      if (inDog || inPil) {
        float dAz = acos(hCos);
        vec3 extra = vec3(0.0);
        if (inDog) {
          float dogAz = 0.388 + 0.14 * el * el;
          vec3 dogRaw = vec3(exp(-pow((dAz - dogAz + 0.007) / 0.020, 2.0)),
                             exp(-pow((dAz - dogAz) / 0.026, 2.0)),
                             exp(-pow((dAz - dogAz - 0.012) / 0.036, 2.0))) * exp(-pow(dEl / 0.042, 2.0));
          extra += mix(vec3(dogRaw.g), dogRaw, 0.40) * 0.11;
        }
        if (inPil) {
          float pil = exp(-pow(dAz / 0.015, 2.0)) * exp(-abs(dEl) / (dEl > 0.0 ? 0.14 : 0.06))
            * smoothstep(0.010, 0.030, abs(dEl));
          extra += vec3(pil * 0.13);
        }
        acc += extra * sc * (uKnee * w * lowSun);
      }
    }
  }
  return acc * hor;
}
void main() {
  vec3 d = normalize(vDir);
  vec3 c = skyAll(d) + vec3(0.32, 0.42, 0.75) * uGlow * uAtmo * (1.0 - 0.6 * uCamView);
  // 高溫炙烤蒸發的高空煙雲（只在鏡頭直視、高溫時計算）：遮蔽部分星光，日落後被下方焦土餘燼由下而上照成暗紅
  float cld = 0.0;
  if (uCamView > 0.5 && uEmber > 0.001 && d.y > 0.0 && d.y < 0.95) {
    vec2 uv = d.xz / (d.y + 0.16) * 0.42;
    float n1 = fb2_3(uv + vec2(uTime * 0.012, uTime * 0.005));
    float n2 = vn2(uv * 2.5 - vec2(uTime * 0.018, -uTime * 0.008) + n1 * 0.65);
    cld = smoothstep(0.36, 0.78, n1 * 0.68 + n2 * 0.32) * smoothstep(0.0, 0.12, d.y) * smoothstep(0.95, 0.18, d.y) * uEmber;
  }
  if (uCamView > 0.5 && uStars > 0.0) {
    vec3 st = (stars(uStarRot * d) * 0.0018 + galaxy(uStarRot * d) * 0.0011 * smoothstep(0.04, 0.45, d.y)) * uStars;
    c += st * (1.0 - 0.85 * cld);
  }
  if (uCamView > 0.5) c += corona(d) + iceAndFly(d);
  if (cld > 0.001) {
    float nW = smoothstep(0.12, 0.72, uNight);
    float under = (1.0 - 0.62 * cld) * smoothstep(0.68, 0.04, d.y);
    vec3 nightCld = mix(vec3(0.05, 0.018, 0.012), vec3(1.15, 0.18, 0.03), under) * uKnee * (0.26 + 0.24 * uEmber);
    vec3 dayCld = c * vec3(0.90, 0.78, 0.68);
    c = mix(c, mix(dayCld, nightCld, nW), cld * (0.28 + 0.56 * nW));
  }
  // 沙塵層：往地平線光程變長，天空逐漸變成沙塵色；材質的空氣透視取 y = 0 的同一個顏色，地面與天空在地平線融合。
  // 照明用 cube map 的地平線以下維持 LUT 原值（地面反光，不改變照明）
  if (uCamView > 0.5 || d.y > -0.08) {
    float tau = uDust.x * uDust.y * exp(-uDust.z / uDust.y) / max(d.y, 1e-3) * exp(-8.0 * max(d.y, 0.0));   // 高仰角不混入地平線色（地平線亮很多，少量混入就成直條）
    vec3 h = skyAll(normalize(vec3(d.x, 0.04, d.z))) + vec3(0.32, 0.42, 0.75) * uGlow * uAtmo * 0.6;
    h = mix(h, dot(h, vec3(0.2126, 0.7152, 0.0722)) * uDustTint, uDust.w);
    c = mix(h, c, exp(-tau));
  }
  gl_FragColor = vec4(c, 1.0);
}`,gd=`
uniform vec3 uSunCenter; uniform float uBig, uSunAtmo, uAtmo;
varying vec3 vN; varying vec3 vP; varying vec3 vW;
float refractR(float e) { return 0.0045 / (max(e, -0.02) + 0.095) * smoothstep(0.30, 0.04, e); }
void main() {
  vP = position; vN = normalize(mat3(modelMatrix) * position);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vec3 rel = w.xyz - cameraPosition;
  float k = uBig * uSunAtmo * uAtmo;
  if (k > 0.001) {
    float D = length(rel);
    vec3 dir = rel / D;
    float e = asin(clamp(dir.y, -1.0, 1.0));
    float e0 = asin(clamp(uSunCenter.y, -1.0, 1.0));
    // 低仰角大氣折射把下緣抬升得比上緣多，太陽相對中心垂直壓扁（仰角 > 17° 時精確為 0）
    float de = (refractR(e) - refractR(e0)) * k;
    float en = clamp(e + de, -1.55, 1.55);
    float ch = length(dir.xz);
    vec2 h = ch > 1e-6 ? dir.xz / ch : vec2(1.0, 0.0);
    rel = vec3(h.x * cos(en), sin(en), h.y * cos(en)) * D;
    w.xyz = cameraPosition + rel;
  }
  vW = rel;
  vec4 p = projectionMatrix * viewMatrix * w;
  gl_Position = p.xyww;
}`,_d=`
uniform vec3 uCol; uniform float uLevel, uBig, uT, uDustTau, uSunAtmo, uAtmo, uHot;
uniform vec4 uOcc[2];   // 較近的太陽：xyz = 方向、w = cos(視半徑)，沒有時 w = 2
varying vec3 vN; varying vec3 vP; varying vec3 vW;
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z); }
void main() {
  vec3 v = normalize(vW);
  // 日食：小太陽是加色混合，蓋不住後面的太陽，故由被遮的一方自己挖掉
  if (dot(v, uOcc[0].xyz) > uOcc[0].w || dot(v, uOcc[1].xyz) > uOcc[1].w) discard;
  float mu = clamp(-dot(normalize(vN), v), 0.0, 1.0);
  // 低仰角熱浪分層折射擾動（巨日貼近地平線時邊緣輕微水平波動）
  float lowBand = smoothstep(0.18, 0.01, v.y) * uBig * uSunAtmo * uAtmo;
  float mirage = lowBand * (0.045 + 0.045 * uHot) * (sin(v.y * 195.0 + uT * 2.4) * 0.65 + sin(v.y * 340.0 - uT * 3.7) * 0.35);
  float muEff = clamp(mu + mirage, 0.0, 1.0);
  vec3 limb = mix(vec3(1.0), pow(vec3(max(muEff, 0.02)), vec3(0.25, 0.45, 0.75)), uBig);
  float gran = vn(vP * 26.0 + uT * 0.4) * 0.6 + vn(vP * 60.0 - uT * 0.6) * 0.4, cell = vn(vP * 7.0 + 3.0) * 0.6 + vn(vP * 15.0) * 0.4;
  float surf = mix(1.0, (0.72 + 0.56 * gran) * mix(1.0, 0.45, smoothstep(0.72, 0.86, cell)) * (0.85 + 0.3 * cell), uBig);
  // 跨氣柱消光：低仰角下緣穿過厚重塵埃與氣層往熾紅推移（保住紅通道亮度、不暗過背後塵霧），上緣伸出濃塵呈金白
  float airLow = 1.0 / max(v.y + 0.055, 0.028);
  vec3 ext = exp(-vec3(0.35, 0.8, 1.7) * uDustTau / max(v.y + 0.06, 0.03));
  vec3 extCross = exp(-vec3(0.005, 0.075, 0.24) * airLow * smoothstep(0.24, 0.0, v.y) * uBig * uSunAtmo * uAtmo);
  // 巨日蓋掉背後的天空（alpha = uBig，預乘），小太陽維持加色
  gl_FragColor = vec4(mix(uCol, pow(uCol, vec3(1.5)), uBig) * uLevel * limb * surf * ext * extCross, uBig);
}`,ef=`
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;   // 永遠在最遠處
}`;async function tf(){let[e,t]=await Promise.all([fetch(`common/sky_lut.json`).then(e=>e.json()),fetch(`common/sky_lut.bin`).then(e=>e.arrayBuffer())]),{n_elev:n,width:r,height:i}=e,o=new Uint16Array(t),s=new Uint16Array(n*r*i*4),l=u.toHalfFloat(1);for(let e=0,t=0;e<o.length;e+=3,t+=4)s[t]=o[e],s[t+1]=o[e+1],s[t+2]=o[e+2],s[t+3]=l;let d=new a(s,r,i,n);return d.type=V,d.format=oe,d.minFilter=d.magFilter=rt,d.wrapS=c,d.wrapT=d.wrapR=K,d.needsUpdate=!0,{tex:d,meta:e}}var nf=[24e3,36e3,48e3],rf=.02,af=1,of=1.6,sf=q.degToRad(.09),cf=e=>q.smoothstep(rf/Math.sin(e),af,of);function lf(e){return e*(sf/e)**+cf(e)}function uf(e){return 1-.76*q.smoothstep(-e,.82,1.22)}function df({omega:e,lat:t},n,r){let i=Math.cos(e*n),a=Math.sin(e*n),o=Math.cos(t),s=Math.sin(t);return r.set(-a,i*o,i*s,i,a*o,a*s,0,s,-o)}function ff(e,t,n){let r=q.smoothstep(Math.asin(q.clamp(e.sunDir[t].y,-1,1)),-e.ang[t],.1);return function(e,t){let n=q.smoothstep(e,1.3,5),r=.6*q.smoothstep(t,.25,.65);return 1-(1-n)*(1-r)}(e.flux[t],n)*r*(1-e.night)}var pf=class e{static async create(t){let n=new e;return await n.init(t),n}async init(e){this.meta=e;let t=await tf(),n=n=>new S({vertexShader:ef,fragmentShader:hd,side:1,depthWrite:!1,uniforms:{uLut:{value:t.tex},uSunDir:{value:[0,1,2].map(()=>new J(0,1,0))},uSunTint:{value:e.sun_colors.map(e=>new J(...e.map(e=>.4+.6*e)))},uSunCol:{value:e.sun_colors.map(e=>new J(...e))},uSunGain:{value:[0,0,0]},uSunFly:{value:[0,0,0]},uGlow:{value:0},uStars:{value:0},uStarRot:{value:new dt},uCamView:{value:n},uNElev:{value:t.meta.n_elev},uEMin:{value:t.meta.e_min},uPow:{value:t.meta.power},uDust:{value:new he(0,80,0,0)},uDustTint:{value:new J(1,1,1)},uKnee:{value:1},uHaze:{value:[0,0,0]},uSunAng:{value:[0,0,0]},uHazeCol:{value:[0,1,2].map(()=>new J(1,1,1))},uAtmo:{value:1},uFreeze:{value:0},uIce:{value:0},uFlyHalo:{value:1},uEmber:{value:0},uNight:{value:0},uTime:{value:0},uSunAtmo:{value:1},uDual:{value:1}}});this.domeMat=n(1),this.cubeMat=n(0),this.cubeMat.uniforms={...this.domeMat.uniforms,uCamView:{value:0}};let r=new _(1,48,24);this.dome=new M(r,this.domeMat),this.dome.frustumCulled=!1,this.dome.renderOrder=-1,this.cubeScene=new y,this.cubeScene.add(new M(r,this.cubeMat)),this.cubeRT=new pn(64,{type:V,generateMipmaps:!1}),this.cubeCam=new un(.1,10,this.cubeRT),this.suns=e.sun_colors.map(e=>{let t=new M(new _(1,64,32),new S({vertexShader:gd,fragmentShader:_d,transparent:!0,blending:5,blendSrc:201,blendDst:205,depthWrite:!1,uniforms:{uCol:{value:new J(...e)},uLevel:{value:40},uBig:{value:0},uT:{value:0},uDustTau:{value:0},uSunCenter:{value:new J(0,1,0)},uSunAtmo:{value:1},uAtmo:{value:1},uHot:{value:0},uOcc:{value:[new he(0,0,0,2),new he(0,0,0,2)]}}}));return t.frustumCulled=!1,t})}addTo(e){e.add(this.dome,...this.suns)}setSunColors(e){(e??this.meta.sun_colors).forEach((e,t)=>{this.domeMat.uniforms.uSunTint.value[t].set(...e.map(e=>.4+.6*e)),this.domeMat.uniforms.uSunCol.value[t].set(...e),this.suns[t].material.uniforms.uCol.value.set(...e)})}update(e,t){let n=this.domeMat.uniforms;df(this.meta.spin,e.t,n.uStarRot.value);for(let r=0;r<3;r++){n.uSunDir.value[r].copy(e.sunDir[r]),n.uSunGain.value[r]=this.meta.sky_gain*Math.min(e.flux[r],60),n.uSunFly.value[r]=cf(e.ang[r]);let i=[0,1,2].filter(t=>e.ang[t]>e.ang[r]||e.ang[t]===e.ang[r]&&t<r),a=nf[i.length],o=a*Math.sin(lf(e.ang[r]));this.suns[r].material.uniforms.uOcc.value.forEach((t,n)=>{let r=i[n];r===void 0?t.set(0,0,0,2):t.set(...e.sunDir[r],Math.cos(lf(e.ang[r])))}),this.suns[r].material.uniforms.uSunCenter.value.copy(e.sunDir[r]),this.suns[r].position.copy(e.sunDir[r]).multiplyScalar(a).add(t.position),this.suns[r].scale.setScalar(o)}n.uGlow.value=this.meta.night_glow*e.night;let r=(e.energy[0]+e.energy[1]+e.energy[2])/this.meta.sun_light_gain;n.uStars.value=8*e.night*e.night*(1-q.smoothstep(r,.02,.12)),this.dome.position.copy(t.position),this.dome.scale.setScalar(t.far*.9)}setLook(e,t,n,r,i){var a;let o=this.domeMat.uniforms,s=i.thin??1,c=1-s*(1-uf(e.temp)),l=s*q.smoothstep(-e.temp,.82,1.22),u=q.smoothstep(e.temp,.25,.65);o.uKnee.value=1/n,o.uDust.value.set(i.sigma,i.height,Math.max(t.position.y,0),i.mix),o.uDustTint.value.copy(i.tint),o.uAtmo.value=c,o.uFreeze.value=l,o.uIce.value=(i.ice??1)*(a=e.temp,q.smoothstep(-a,.3,.62)*(1-.72*q.smoothstep(-a,.96,1.24))),o.uFlyHalo.value=i.flyHalo??1,o.uEmber.value=(i.ember??1)*function(e){return q.smoothstep(e,.25,.68)}(e.temp),o.uNight.value=e.night,o.uTime.value=r,o.uSunAtmo.value=i.sunAtmo??1,o.uDual.value=i.dual??1;for(let t=0;t<3;t++){o.uHaze.value[t]=i.haze*ff(e,t,e.temp),o.uSunAng.value[t]=e.ang[t];let a=Math.max(e.sunDir[t].y,0),s=Math.min(1/(a+.06),10)-1,l=o.uSunTint.value[t],d=o.uHazeCol.value[t];d.set(l.x*1.1,l.y*Math.exp(-.05*s),l.z*.92*Math.exp(-.14*s)),d.divideScalar(.2126*d.x+.7152*d.y+.0722*d.z);let f=this.suns[t].material.uniforms,p=q.smoothstep(q.radToDeg(e.ang[t]),1.5,4.5);f.uBig.value=p,f.uLevel.value=q.lerp(q.lerp(30,120,cf(e.ang[t])),6,p)/n,f.uT.value=r,f.uDustTau.value=i.sigma*i.height*1.5,f.uSunAtmo.value=i.sunAtmo??1,f.uAtmo.value=c,f.uHot.value=u}}renderCube(e){return this.cubeCam.update(e,this.cubeScene),this.cubeRT.texture}},mf={skyCube:{value:null},hazeLength:{value:4e3}},hf=new le,gf=new Map,_f=[];function ep(e,t,n){let r=`${e}/${t}`;if(!gf.has(r)){let i=`common/textures/${e}/${e}_${t}_2k.jpg`,a;_f.push(new Promise((e,t)=>{a=hf.load(i,e,void 0,()=>t(Error(`貼圖載入失敗：${i}`)))})),a.wrapS=a.wrapT=c,a.colorSpace=t===`diff`?E:``,a.anisotropy=n,gf.set(r,a)}return gf.get(r)}var tp=`
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec2 hash22(vec2 p) { vec3 a = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); a += dot(a, a.yzx + 33.33);
  return fract((a.xx + a.yz) * a.zy); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x), u.y),
             mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x), u.y), u.z);
}
// Blender Noise Texture 的近似：fBm，輸出約落在 [0,1]、平均 0.5
float fbm(vec3 p, int oct) {
  float a = 0.5, s = 0.0, n = 0.0;
  for (int i = 0; i < 8; i++) { if (i >= oct) break; s += a * vnoise(p); n += a; p = p * 2.03 + 17.1; a *= 0.5; }
  return s / n;
}
float mapr(float v, float a, float b) { return clamp((v - a) / (b - a), 0.0, 1.0); }
mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
// Voronoi 到格邊的距離（Blender DISTANCE_TO_EDGE）：iq 的兩階段演算法
float voronoiEdge(vec2 x) {
  vec2 n = floor(x), f = fract(x), mg = vec2(0), mr = vec2(0); float md = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(i, j), r = g + hash22(n + g) - f; float d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = g; } }
  md = 8.0;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
    vec2 g = mg + vec2(i, j), r = g + hash22(n + g) - f;
    if (dot(mr - r, mr - r) > 1e-5) md = min(md, dot(0.5 * (mr + r), normalize(r - mr))); }
  return md;
}
uniform samplerCube uSkyCube;
uniform float uHazeLength;
varying vec3 vWPos;
varying vec3 vWNormal;
`,np=`
{
  vec3 toFrag = vWPos - cameraPosition;
  float fogF = 1.0 - exp(-length(toFrag) / uHazeLength);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, textureLod(uSkyCube, normalize(toFrag), 0.0).rgb, fogF);
}`;function rp(e,t,n,r,i=null){t&&t.setupMaterial(e);let a=e.onBeforeCompile;return e.onBeforeCompile=(e,t)=>{a(e,t),function(e,t){e.uniforms.uSkyCube=mf.skyCube,e.uniforms.uHazeLength=mf.hazeLength,t&&Object.assign(e.uniforms,t.uniforms),e.vertexShader=e.vertexShader.replace(`#include <common>`,`#include <common>
varying vec3 vWPos;
varying vec3 vWNormal;`).replace(`#include <worldpos_vertex>`,`#include <worldpos_vertex>
      {
        vec4 wp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp;
        #endif
        vWPos = (modelMatrix * wp).xyz;
        vec3 on = objectNormal;
        #ifdef USE_INSTANCING
          on = mat3(instanceMatrix) * on;
        #endif
        vWNormal = normalize(mat3(modelMatrix) * on);
      }`),e.fragmentShader=e.fragmentShader.replace(`#include <common>`,`#include <common>
`+tp+(t?t.glsl:``)+`
//__MAT_DECL__`).replace(`#include <fog_fragment>`,t?.fog??np)}(e,i),n(e)},e.customProgramCacheKey=()=>r,e}var ip={value:0},ap={value:new he(0,80,0,0)},op={map:{value:null},half:{value:64},on:{value:1}},sp={uniforms:{uTemp:ip,uDust:ap},glsl:`uniform float uTemp; uniform vec4 uDust;
// 溫度 → 冰封程度、灼燒程度（與 temperature_bands 相同區間）
float coldBand() { return mapr(uTemp, -0.3, -1.2); }
float hotBand() { return mapr(uTemp, 0.25, 0.65); }
// 霜：先積在朝上、凹處與雜訊較高的地方，完全冰封時仍露出約兩成原本的材質（全白一片會失去質感）
// up = 朝上程度、cavity = 0~1 凹處；回傳覆蓋率
float frostCover(vec3 P, float up, float cavity) {
  float cold = coldBand(); if (cold <= 0.0) return 0.0;
  float n = 0.55 * fbm(P * 0.35, 4) + 0.45 * fbm(P * 2.7 + 11.0, 3);
  float v = 0.42 * n + 0.30 * cavity + 0.40 * up;
  return smoothstep(1.02 - 0.62 * cold, 1.22 - 0.62 * cold, v + 0.12) * min(1.0, cold * 3.0);
}
vec3 frostCol(vec3 P) { return mix(vec3(0.50, 0.62, 0.74), vec3(0.84, 0.89, 0.93), fbm(P * 0.9 + 5.0, 4)); }
float lum3(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`,fog:`
{
  vec3 toFrag = vWPos - cameraPosition; float fd = length(toFrag); vec3 fdir = toFrag / fd;
  float hx = toFrag.y / uDust.y;
  float hInt = abs(hx) < 1e-3 ? 1.0 : (1.0 - exp(-hx)) / hx;
  float tau = uDust.x * fd * exp(-max(cameraPosition.y, 0.0) / uDust.y) * hInt * (0.55 + 0.9 * vnoise(vec3(vWPos.xz * 0.006, uDust.z)));
  vec3 fc = textureLod(uSkyCube, vec3(fdir.x, max(fdir.y, 0.0), fdir.z), 0.0).rgb;
  gl_FragColor.rgb = mix(fc, gl_FragColor.rgb, exp(-fd / uHazeLength - tau));
}`},cp=(e,t,n,r)=>rp(e,t,n,r,sp),lp=50331648;function up(e,t,n,r,i,a=1,o=!0){let s=e=>{let t=e.clone();return t.repeat.set(1/r,1/r),t.needsUpdate=!0,t};return cp(new ln({map:s(ep(n,`diff`,t)),roughnessMap:s(ep(n,`rough`,t)),normalMap:s(ep(n,`nor_gl`,t)),normalScale:new W(a,a),color:new H(...i),roughness:1,metalness:0}),e,e=>{e.fragmentShader=e.fragmentShader.replace(`#include <map_fragment>`,`#include <map_fragment>
  float sFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    ${o?`
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.62, 0.55, 0.48), mapr(fbm(P * 0.05, 6), 0.35, 0.75));     // 大塊污漬
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.6, 0.55, 0.5), mapr(fbm(P * vec3(0.4, 0.4, 0.033), 4), 0.45, 0.7)); // 垂直流痕
    float sandLine = mapr(vWPos.y + fbm(P * 0.3, 4) * 2.0, 4.0, 0.5);                                    // 基部積沙
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.3, 0.17), sandLine);`:``}
    vec3 Nw = normalize(vWNormal);
    ${o?`
    // 風化：階面與樑頂積沙（朝上的面）、一塊塊石材深淺不一、崩落的淺色斷面、棱邊下方的雨痕
    float block = hash13(floor(vec3(P.xy / 3.0, P.z / 1.5) + 0.01));
    diffuseColor.rgb *= 0.78 + 0.44 * block;
    float chip = mapr(fbm(P * 1.3 + 50.0, 4), 0.60, 0.68);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.55 + vec3(0.03, 0.02, 0.01), chip * 0.6);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.30, 0.18), smoothstep(0.6, 0.95, Nw.y) * (0.45 + 0.55 * mapr(fbm(P * 0.8, 3), 0.35, 0.6)));`:``}
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.055, 0.042, 0.036) * (0.5 + 2.0 * lum3(diffuseColor.rgb)), hotBand());
    sFrost = frostCover(P, smoothstep(-0.1, 0.9, Nw.y), 1.0 - mapr(lum3(diffuseColor.rgb), 0.05, 0.4));
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), sFrost);
  }`).replace(`#include <roughnessmap_fragment>`,`#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.6, sFrost);`)},`stone-${n}-${o}`)}var dp=e=>Math.max(0,Math.min(1,e)),fp=(e,t,n)=>{let r=dp((e-t)/(n-t));return r*r*(3-2*r)},pp=2800,mp=40,hp=22,gp=new it(0,0,0,`YXZ`),_p=new J,em={type:`change`},tm={type:`lock`},nm={type:`unlock`},rm=.002,im=Math.PI/2,am=class extends an{constructor(e,t=null){super(e,t),this.isLocked=!1,this.minPolarAngle=0,this.maxPolarAngle=Math.PI,this.pointerSpeed=1,this._onMouseMove=om.bind(this),this._onPointerlockChange=sm.bind(this),this._onPointerlockError=cm.bind(this),this.domElement!==null&&this.connect(this.domElement)}connect(e){super.connect(e),this.domElement.ownerDocument.addEventListener(`mousemove`,this._onMouseMove),this.domElement.ownerDocument.addEventListener(`pointerlockchange`,this._onPointerlockChange),this.domElement.ownerDocument.addEventListener(`pointerlockerror`,this._onPointerlockError)}disconnect(){this.domElement.ownerDocument.removeEventListener(`mousemove`,this._onMouseMove),this.domElement.ownerDocument.removeEventListener(`pointerlockchange`,this._onPointerlockChange),this.domElement.ownerDocument.removeEventListener(`pointerlockerror`,this._onPointerlockError)}dispose(){this.disconnect()}getDirection(e){return e.set(0,0,-1).applyQuaternion(this.object.quaternion)}moveForward(e){if(this.enabled===!1)return;let t=this.object;_p.setFromMatrixColumn(t.matrix,0),_p.crossVectors(t.up,_p),t.position.addScaledVector(_p,e)}moveRight(e){if(this.enabled===!1)return;let t=this.object;_p.setFromMatrixColumn(t.matrix,0),t.position.addScaledVector(_p,e)}lock(e=!1){this.domElement.requestPointerLock({unadjustedMovement:e})}unlock(){this.domElement.ownerDocument.exitPointerLock()}};function om(e){if(this.enabled===!1||this.isLocked===!1)return;let t=this.object;gp.setFromQuaternion(t.quaternion),gp.y-=e.movementX*rm*this.pointerSpeed,gp.x-=e.movementY*rm*this.pointerSpeed,gp.x=Math.max(im-this.maxPolarAngle,Math.min(im-this.minPolarAngle,gp.x)),t.quaternion.setFromEuler(gp),this.dispatchEvent(em)}function sm(){this.domElement.ownerDocument.pointerLockElement===this.domElement?(this.dispatchEvent(tm),this.isLocked=!0):(this.dispatchEvent(nm),this.isLocked=!1)}function cm(){console.error(`THREE.PointerLockControls: Unable to use Pointer Lock API`)}var lm=1.7,um=4,dm=14,fm=5.5,pm=12,mm=.7,hm=.3,gm=new J(0,-1,0),_m=class{constructor(e,t,n,r,i=null){this.camera=e,this.controls=new am(e,t),this.ground=n,this.obstacles=r,this.extraBlocked=i,this.ray=new sn,this.ray.firstHitOnly=!0,this.keys=new Set,this.jumpQueued=!1,this.vy=0,this.feet=new J,this.onGround=!0,this.enabled=!1,addEventListener(`keydown`,e=>{this.enabled&&(this.keys.add(e.code),e.code===`Space`&&(this.jumpQueued=!0))}),addEventListener(`keyup`,e=>this.keys.delete(e.code))}groundAt(e,t,n){this.ray.set(new J(e,t+1.2,n),gm),this.ray.far=400;let r=this.ray.intersectObjects(this.ground,!1)[0];return r?r.point.y:null}enable(e){this.enabled=!0;let t=e.position,n=this.groundAt(t.x,t.y+50,t.z);this.feet.set(t.x,n??t.y-lm,t.z);let r=new it().setFromQuaternion(e.quaternion,`YXZ`);this.camera.quaternion.setFromEuler(new it(r.x,r.y,0,`YXZ`)),this.vy=0,this.sync()}disable(){this.enabled=!1,this.keys.clear(),this.controls.unlock()}sync(){this.camera.position.set(this.feet.x,this.feet.y+lm,this.feet.z)}blocked(e,t,n){return this.extraBlocked?.(e,t,n)?!0:(this.ray.set(new J(e.x,e.y+.5,e.z),t),this.ray.far=n+.4,this.ray.intersectObjects(this.obstacles,!1).length>0)}update(e){if(!this.enabled)return;e=Math.min(e,.1);let t=this.keys,n=new J;this.camera.getWorldDirection(n),n.y=0,n.normalize();let r=new J().crossVectors(n,this.camera.up).normalize(),i=new J;if(t.has(`KeyW`)&&i.add(n),t.has(`KeyS`)&&i.sub(n),t.has(`KeyD`)&&i.add(r),t.has(`KeyA`)&&i.sub(r),i.lengthSq()>0){let n=(t.has(`ShiftLeft`)||t.has(`ShiftRight`)?dm:um)*e,r=Math.ceil(n/hm),a=n/r;i.normalize();for(let e=0;e<r;e++)for(let e of[i,new J(i.x,0,0),new J(0,0,i.z)]){if(e.lengthSq()<1e-6)continue;let t=e.clone().normalize(),n=this.feet.x+t.x*a,r=this.feet.z+t.z*a,i=this.groundAt(n,this.feet.y,r);if(!(this.blocked(this.feet,t,a)||i===null||i>this.feet.y+mm)){this.feet.x=n,this.feet.z=r,this.onGround&&i>this.feet.y&&(this.feet.y=i);break}}}this.jumpQueued&&this.onGround&&(this.vy=fm,this.onGround=!1),this.jumpQueued=!1;let a=this.groundAt(this.feet.x,this.feet.y,this.feet.z);this.vy-=pm*e,this.feet.y+=this.vy*e,a!==null&&this.feet.y<=a&&(this.feet.y=a,this.vy=0,this.onGround=!0),this.sync()}};function eh(e,t=24,n=[0,40,150,500,1500,4e3,1e9]){let r=e.index.array,i=e.attributes.position.array,a=r.length/3,o=n.length-1,s=new Int32Array(a),c=new Int32Array(t*o);for(let e=0;e<a;e++){let a=0,o=0;for(let t=0;t<3;t++){let n=r[3*e+t];a+=i[3*n],o+=i[3*n+2]}a/=3,o/=3;let l=Math.hypot(a,o),u=0;for(;l>=n[u+1];)u++;let d=u===0?0:Math.floor((Math.atan2(o,a)+Math.PI)/(2*Math.PI)*t)%t,f=u*t+d;s[e]=f,c[f]++}let l=new Int32Array(i.length/3).fill(-1),u=Object.entries(e.attributes),d=[];for(let e=0;e<c.length;e++){if(!c[e])continue;let t=new Uint32Array(c[e]*3),n=[],i=0;for(let o=0;o<a;o++)if(s[o]===e)for(let e=0;e<3;e++){let a=r[3*o+e];l[a]<0&&(l[a]=n.length,n.push(a)),t[i++]=l[a]}let o=new lt;for(let[e,t]of u){let r=t.itemSize,i=new t.array.constructor(n.length*r);for(let e=0;e<n.length;e++)for(let a=0;a<r;a++)i[e*r+a]=t.array[n[e]*r+a];o.setAttribute(e,new z(i,r,t.normalized))}o.setIndex(new z(t,1)),o.computeBoundingSphere(),o.computeBoundingBox();for(let e of n)l[e]=-1;d.push(o)}return d}function th(e,t,n,r,i,a=150){let o=new Map,s=new j;for(let e=0;e<i;e++){let t=r+16*e,i=`${Math.floor(n[t+12]/a)},${Math.floor(n[t+14]/a)}`;o.has(i)||o.set(i,[]),o.get(i).push(t)}let c=[];for(let r of o.values()){let i=new m(e,t,r.length);r.forEach((e,t)=>i.setMatrixAt(t,s.fromArray(n,e))),i.computeBoundingSphere(),c.push(i)}return c}var nh=-.35,rh=.5,ih=.6;async function ah(e,t){let n=await fetch(e);if(!n.ok)throw Error(`載入失敗（HTTP ${n.status}）：${e}`);let r=Number(n.headers.get(`content-length`))||0,i;if(!t||!n.body)i=await n.arrayBuffer(),t&&t(i.byteLength,r||i.byteLength);else{let e=n.body.getReader(),a=[],o=0;for(;;){let{done:n,value:i}=await e.read();if(n)break;a.push(i),o+=i.byteLength,t(o,r||o)}let s=new Uint8Array(o),c=0;for(let e of a)s.set(e,c),c+=e.byteLength;i=s.buffer}let a=new Uint8Array(i,0,Math.min(2,i.byteLength));if(a.length<2||a[0]!==31||a[1]!==139)return i;let o=new DecompressionStream(`gzip`),s=new Blob([i]).stream().pipeThrough(o);return new Response(s).arrayBuffer()}async function oh(e,t,n){if(!n&&!e.endsWith(`.gz`))return ta(e,t);let r=await ah(e,n);if(r.byteLength!==t)throw Error(`${e} 大小不符：${r.byteLength} ≠ ${t} 位元組，請重新匯出或複製`);return r}async function sh(e){for(let t of[`ground_meta.json`,`timeline.json`]){let n=await fetch(e+t);if(!n.ok)continue;let r=await n.json().catch(()=>null),i=r?.meta??r;if(i?.rock_counts&&i?.terrain_maps?.half)return i}throw Error(`載入失敗：找不到 ${e}ground_meta.json 或 timeline.json`)}async function ch({dir:e,meta:t,record:n=!1,params:r=new URLSearchParams,W:i,H:a,canvas:s,renderer:l,scene:u,camera:d,say:f=()=>{},onProgress:p=null}){let m=(e,t)=>{f(t),p?.(e,t)};m(.05,`載入天空查表…`);let g=await pf.create(t);g.addTo(u),mf.hazeLength.value=t.haze_length;let _=new md({maxFar:2500,cascades:4,mode:`practical`,parent:u,shadowMapSize:2048,lightDirection:new J(0,-1,0),camera:d,lightFar:4e3,lightMargin:400,lightIntensity:0,shadowBias:-2e-4});_.fade=!0;for(let e of _.lights)e.shadow.normalBias=.3;let v=t.sun_colors.map(e=>{let t=new o(new H(...e),0);return u.add(t,t.target),t}),y=new o(new H(.62,.72,1),0);y.position.set(Math.cos(.6),Math.tan(.6),Math.sin(.6)),u.add(y,y.target);let b=l.capabilities.getMaxAnisotropy();m(.12,`下載地形與建築…`);let ee=new ac,x=t.assets??{},C=e+(x.scene??`scene.glb`),w=e+(x.rocks_glb??`rocks.glb`),T=e+(x.rocks_bin??`rocks.bin`),E=e+(x.terrain_maps??`terrain_maps.bin`),D=x.terrain_maps_dim??2048,ie=D===2048?lp:D*D*12,O=64*t.rock_counts.reduce((e,t)=>e+t,0),B={scene:0,maps:0,rocks:0},A=()=>{let e=.12+.7*(B.scene*.52+B.maps*.45+B.rocks*.03);m(Math.min(e,.84),`下載地形與建築… ${Math.round(e*100)}%`)},ae=async(t,n)=>{if(t.endsWith(`.gz`)){let r=await ah(t,p?(e,t)=>{B[n]=Math.min(e/Math.max(t,1),1),A()}:null);return ee.parseAsync(r,e)}return new Promise((e,r)=>{ee.load(t,e,e=>{p&&e.lengthComputable&&e.total>0&&(B[n]=Math.min(e.loaded/e.total,1),A())},r)})},[oe,N,se,ce]=await Promise.all([ae(C,`scene`),ae(w,`rocks`),oh(T,O,p?(e,t)=>{B.rocks=Math.min(e/Math.max(t,1),1),A()}:null),oh(E,ie,p?(e,t)=>{B.maps=Math.min(e/Math.max(t,1),1),A()}:null)]);m(.86,`建立地表材質與實例…`);let F={ground:function(e,t,n,r){let i=new ln({roughness:1,metalness:0}),a=Math.min(8,t),o={sandD:{value:ep(`sandy_gravel_02`,`diff`,a)},sandN:{value:ep(`sandy_gravel_02`,`nor_gl`,a)},crustD:{value:ep(`rock_boulder_cracked`,`diff`,a)},crustN:{value:ep(`rock_boulder_cracked`,`nor_gl`,a)},cliffD:{value:ep(`cliff_side`,`diff`,a)},cliffN:{value:ep(`cliff_side`,`nor_gl`,a)},tMaps:{value:n},uMapSize:{value:new J(2*r.half[0],2*r.half[1],r.crack_tile)}};return Object.assign(o,{uContact:op.map,uContactHalf:op.half,uContactOn:op.on}),cp(i,e,e=>{Object.assign(e.uniforms,o),e.fragmentShader=e.fragmentShader.replace(`//__MAT_DECL__`,`
uniform sampler2D uContact; uniform float uContactHalf, uContactOn;
uniform sampler2D sandD, sandN, crustD, crustN, cliffD, cliffN;
uniform highp sampler2DArray tMaps; uniform vec3 uMapSize;
// 取樣一層貼圖（顏色＋法線）並依權重 w 累加，w = 0 不取樣。p 為世界公尺、px / py 為其螢幕導數；貼圖轉 ang、一張 size 公尺。
// 尺度必須是常數：把 size 寫成隨相機距離變化的話，鏡頭一動貼圖就在地面上滑動。法線轉回世界軸向後才能混合
void layer(sampler2D tD, sampler2D tN, vec2 p, vec2 px, vec2 py, float ang, float size, vec2 off, float w, inout vec3 c, inout vec3 n) {
  if (w <= 0.0) return;
  mat2 R = rot2(ang); vec2 uv = R * p / size + off, dx = R * px / size, dy = R * py / size;
  c += w * textureGrad(tD, uv, dx, dy).rgb;
  vec3 t = textureGrad(tN, uv, dx, dy).rgb * 2.0 - 1.0;
  n += w * vec3(rot2(-ang) * t.xy, t.z);
}
// 風紋（Blender Wave：bands X、scale 0.9、distortion 6）高度沿 x 的斜率；扭曲項變化慢，斜率只取主波
float rippleSlope(vec3 p) { return 9.0 * cos(p.x * 18.0 + 6.0 * (fbm(p * 0.9, 3) * 2.0 - 1.0)); }`).replace(`#include <map_fragment>`,`
  vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);          // Blender 座標（Z 向上）
  float dist = length(vWPos - cameraPosition), pxl = max(length(dFdx(P.xy)), length(dFdy(P.xy)));
  // --- 俯視地形圖：近圖 6 cm、中圖 1.5 m 一格；網格頂點間的溝與階在這裡補回來
  float ext = max(abs(P.x), abs(P.y));
  float inNear = 1.0 - smoothstep(0.80, 0.97, ext * 2.0 / uMapSize.y), inMid = 1.0 - smoothstep(0.80, 0.97, ext * 2.0 / uMapSize.x);
  vec4 tm = mix(texture(tMaps, vec3(P.xy / uMapSize.x + 0.5, 0.0)), texture(tMaps, vec3(P.xy / uMapSize.y + 0.5, 1.0)), inNear);
  vec3 nMap = vec3(tm.x * 2.0 - 1.0, 0.0, -(tm.y * 2.0 - 1.0)); nMap.y = sqrt(max(1.0 - dot(nMap, nMap), 0.02));
  vec3 Ng = normalize(mix(normalize(vWNormal), nMap, inMid));
  float relief = mix(0.5, tm.w, inMid), openness = mapr(relief, 0.22, 0.62);
  // --- 分層：坡度 → 岩壁；淤積與凹處 → 沙；其餘是地殼
  float n1 = fbm(P * 0.11, 4), n2 = fbm(vec3(P.xy * 0.011, 3.0), 4);
  float slope = 1.0 - Ng.y;
  float rock = smoothstep(0.035, 0.16, slope + (n1 - 0.5) * 0.10 + (relief - 0.5) * 0.12);
  float sand = mapr(tm.z * inMid + (n1 - 0.5) * 1.1 + (n2 - 0.5) * 1.3, 0.06, 0.42) * (1.0 - rock);
  float farT = smoothstep(25.0, 160.0, dist);          // 遠處淡到放大的同一張圖，不露重複；兩個尺度都固定
  // --- 沙
  float vari = mapr(n1, 0.35, 0.65);
  vec2 dPx = dFdx(P.xy), dPy = dFdy(P.xy);
  vec3 cSand = vec3(0.0), nSand = vec3(0.0), cCrust = vec3(0.0), nCrust = vec3(0.0), cRock = vec3(0.0), tRock = vec3(0.0);
  if (sand > 0.0) {
    layer(sandD, sandN, P.xy, dPx, dPy, 0.0, 2.53, vec2(0.0), 1.0 - vari, cSand, nSand);
    layer(sandD, sandN, P.xy, dPx, dPy, 0.9, 7.84, vec2(0.37, 0.71), vari, cSand, nSand);
    cSand *= vec3(1.42, 1.16, 0.90);
  }
  // --- 地殼
  float kMix = 0.25 + 0.5 * vari;
  layer(crustD, crustN, P.xy, dPx, dPy, 0.4, 2.6, vec2(0.0), (1.0 - farT) * (1.0 - kMix), cCrust, nCrust);
  layer(crustD, crustN, P.xy, dPx, dPy, 2.0, 8.7, vec2(0.0), (1.0 - farT) * kMix, cCrust, nCrust);
  layer(crustD, crustN, P.xy, dPx, dPy, 2.0, 41.0, vec2(0.0), farT, cCrust, nCrust);
  cCrust *= vec3(0.62, 0.58, 0.55);
  // --- 岩壁：沿較陡的水平軸側投影，v = 高度，層理保持水平
  vec2 sw = pow(abs(Ng.zx) + 1e-3, vec2(4.0)); sw /= sw.x + sw.y;       // x：法線朝北南（投影到 x-z）、y：朝東西
  vec2 pX = vec2(P.x, P.z + 0.35 * n1), pY = vec2(P.y, pX.y), xx = dFdx(pX), xy = dFdy(pX), yx = dFdx(pY), yy = dFdy(pY);
  if (rock > 0.0) {
    layer(cliffD, cliffN, pX, xx, xy, 0.0, 3.4, vec2(0.0), sw.x * (1.0 - farT), cRock, tRock);
    layer(cliffD, cliffN, pY, yx, yy, 0.0, 3.4, vec2(0.31), sw.y * (1.0 - farT), cRock, tRock);
    layer(cliffD, cliffN, pX, xx, xy, 0.0, 27.0, vec2(0.0), sw.x * farT, cRock, tRock);
    layer(cliffD, cliffN, pY, yx, yy, 0.0, 27.0, vec2(0.31), sw.y * farT, cRock, tRock);
    cRock = mix(vec3(lum3(cRock)), cRock, 0.55) * vec3(1.02, 0.88, 0.76);  // 原圖偏橘紅，收斂成赭褐
    // 大尺度岩層：整座山同一高度同一色帶；遠處淡到較寬的一組
    float farS = smoothstep(300.0, 2500.0, dist), zS = P.z + 6.0 * n2;
    float strata = farS < 1.0 ? fbm(vec3(P.xy * 0.004, zS * 0.55), 4) : 0.0;
    if (farS > 0.0) strata = mix(strata, fbm(vec3(P.xy * 0.004, zS * 0.07), 4), farS);
    cRock *= mix(vec3(0.60, 0.55, 0.52), vec3(1.30, 1.20, 1.06), mapr(strata, 0.33, 0.67));
  }
  // --- 龜裂網：板塊深淺不一、縫裡暗。寬度下限取像素大小並等比例變淡，遠處不閃
  vec4 ck = texture(tMaps, vec3(P.xy / uMapSize.z, 2.0));
  float cellPx = pxl * ${(16/48).toFixed(4)};
  float e1 = ck.x * 0.25, e2 = ck.y * 0.25;
  float crackZone = mapr(n2 + 0.35 * (n1 - 0.5), 0.36, 0.52) * (1.0 - rock);
  float cw = 0.010 + 0.022 * n1;
  float line1 = (1.0 - smoothstep(cw * 0.4, max(cw, cellPx), e1)) * min(1.0, cw / max(cellPx, 1e-4));
  float line2 = (1.0 - smoothstep(0.02, max(0.06, cellPx * 4.0), e2)) * min(1.0, 0.06 / max(cellPx * 4.0, 1e-4));
  float cracks = max(line1, 0.55 * line2 * mapr(n1, 0.45, 0.6)) * crackZone * (1.0 - 0.8 * sand);
  cCrust *= mix(1.0, 0.80 + 0.40 * ck.z, crackZone) * mix(1.0, 0.92 + 0.16 * ck.w, crackZone);
  // --- 混合：地殼與沙以貼圖明暗當高度，沙先填低處
  sand = smoothstep(0.25, 0.75, sand + (0.5 - mapr(lum3(cCrust), 0.05, 0.30)) * 0.55 * sand * (1.0 - sand) * 4.0);
  vec3 col = mix(cCrust, cSand, sand);
  col = mix(col, cRock, rock);
  col *= mix(vec3(1.10, 1.02, 0.94), vec3(0.72, 0.66, 0.62), mapr(fbm(P * 0.004, 4), 0.3, 0.7));   // 250 m 尺度色調起伏
  float streak = fbm(vec3(rot2(0.35) * P.xy * vec2(0.09, 0.55), 2.0), 3);     // 風吹走細沙的長條
  col *= mix(1.0, mix(0.80, 1.14, mapr(streak, 0.3, 0.7)), 1.0 - rock);
  col *= mix(0.50, 1.18, openness) * (1.0 - 0.80 * cracks);                  // 稜線亮、溝與縫暗
  float cold = coldBand(), hot = hotBand();
  // 岩塊落地陰影：俯視烘的岩塊投影（模糊後），岩塊邊的地面變暗，不再像浮在地上
  vec2 cuv = vWPos.xz / (2.0 * uContactHalf) + 0.5;
  float occ = 0.0;
  if (all(greaterThan(cuv, vec2(0.0))) && all(lessThan(cuv, vec2(1.0)))) occ = texture2D(uContact, cuv).r * uContactOn;
  float frost = 0.0;
  if (cold > 0.0) {   // 霜：朝上的面與凹處先積，陡壁露出岩層
    float cavity = 0.5 * (1.0 - openness) + 0.5 * (1.0 - mapr(lum3(col), 0.04, 0.28));
    frost = frostCover(P, 0.88 * smoothstep(0.60, 0.97, Ng.y), cavity * 0.8 + 0.35 * fbm(vec3(rot2(0.35) * P.xy * vec2(0.25, 1.1), 7.0), 3)) * (1.0 - 0.85 * cracks);
  }
  col = mix(col, vec3(0.055, 0.042, 0.036) * (0.4 + 0.7 * lum3(col) / 0.2), hot);   // 焦黑但保留地面紋理
  diffuseColor.rgb = mix(col, frostCol(P) * mix(0.75, 1.0, openness), frost) * (1.0 - 0.72 * occ);
  float gRough = mix(mix(0.92, 0.97, sand), 0.86, rock);
  // 冰面：多數是粉霜（粗糙），零星亮冰
  if (frost > 0.0) gRough = mix(gRough, mix(0.85, 0.28, mapr(fbm(P * 0.45 + 40.0, 4), 0.56, 0.68)), frost);
  gRough = max(gRough, 0.85 * smoothstep(30.0, 250.0, dist));   // 遠處法線細於像素，光滑面會閃成亮點
  // 熔岩：沿同一張龜裂網（e1 主縫、e2 細縫）。寬度、亮度隨位置變化，部分區域已冷卻；中心橙黃、邊緣暗紅。
  // 陡壁上少，寬度下限取像素大小並等比例降低亮度：遠處不閃爍、也不會變成滿地亮點
  vec3 gEmis = vec3(0.0);
  if (hot > 0.001) {
    float heatN = mapr(fbm(P * 0.045 + 3.0, 4), 0.38, 0.66);
    float wd = 0.004 + 0.022 * fbm(P * 0.9 + 9.0, 3) * heatN;
    float wm = max(cellPx, 0.014);   // 龜裂網一格像素 0.008：比這細的縫取樣時會斷成一點一點
    float c1 = (1.0 - smoothstep(0.0, max(wd, wm), e1)) * min(1.0, 1.4 * wd / wm);
    float px2 = cellPx * 4.0, c2 = (1.0 - smoothstep(0.0, max(0.02, px2), e2)) * min(1.0, 0.02 / max(px2, 1e-4));
    float glow = exp(-e1 * 22.0) * 0.02 * step(e1, 0.249);                    // 裂縫旁被烤紅的岩殼
    float I = (c1 + 0.22 * c2 * heatN + glow) * (0.12 + 0.88 * heatN) * hot * (1.0 - 0.75 * rock) * inMid;
    gEmis = mix(vec3(0.9, 0.10, 0.006), vec3(1.0, 0.52, 0.07), smoothstep(0.15, 0.7, c1 * heatN)) * I * 12.0;
  }
  // --- 法線：俯視貼圖的切線 = 東、副切線 = 北；岩壁的切線 = 水平、副切線 = 朝上
  vec3 T = normalize(vec3(1, 0, 0) - Ng * Ng.x), B = cross(Ng, T);
  vec3 nTop = mix(nCrust, nSand, sand);
  vec3 dTop = (T * nTop.x + B * nTop.y) * mix(mix(1.15, 1.0, sand), 0.7, frost) * (1.0 - 0.55 * smoothstep(8.0, 60.0, dist));   // 低角度太陽下太強會碎成黑白雜點
  vec3 dSide = (vec3(sw.x, 0.0, -sw.y) * tRock.x + vec3(0, 1, 0) * tRock.y) * mix(2.2, 1.4, frost);
  vec3 nW = normalize(Ng + mix(dTop, dSide, rock));
  if (dist < 40.0 && crackZone > 0.0) {   // 板塊邊緣下彎：對龜裂網的高度取差分
    vec2 e = vec2(max(0.03, pxl), 0.0);
    vec2 g = vec2(textureLod(tMaps, vec3((P.xy + e.xy) / uMapSize.z, 2.0), 0.0).x - textureLod(tMaps, vec3((P.xy - e.xy) / uMapSize.z, 2.0), 0.0).x,
                  textureLod(tMaps, vec3((P.xy + e.yx) / uMapSize.z, 2.0), 0.0).x - textureLod(tMaps, vec3((P.xy - e.yx) / uMapSize.z, 2.0), 0.0).x);
    nW = normalize(nW - (T * g.x + B * g.y) * exp(-e1 * 38.0) * 2.4 * crackZone * (1.0 - 0.7 * sand) * (1.0 - smoothstep(20.0, 40.0, dist)));
  }
  float zone = sand * (1.0 - 0.45 * cold) * (1.0 - smoothstep(40.0, 90.0, dist));   // 風紋只在積沙上（冰封後仍在）
  if (zone > 0.01) nW = normalize(nW - 0.010 * zone * rippleSlope(P) * T);`).replace(`#include <roughnessmap_fragment>`,`float roughnessFactor = gRough;`).replace(`#include <normal_fragment_maps>`,`normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);`).replace(`#include <emissivemap_fragment>`,`totalEmissiveRadiance += gEmis;`)},`ground`)}(_,b,function(e,t){let n=Math.round(Math.sqrt(e.byteLength/12));if(n*n*12!==e.byteLength||n!==2048&&n!==1024)throw Error(`terrain_maps 大小不符：${e.byteLength} 位元組`);let r=new on(new Uint8Array(e),n,n,3);return r.wrapS=r.wrapT=c,r.magFilter=rt,r.minFilter=pe,r.generateMipmaps=!0,r.anisotropy=t,r.needsUpdate=!0,r}(ce,Math.min(8,b)),t.terrain_maps),pyramid:up(_,b,`sandstone_blocks_05`,3,[1,.85,.7]),dryhouse:up(_,b,`sandstone_blocks_05`,2.5,[.88,.78,.66]),tower:up(_,b,`sandstone_blocks_05`,2,[.72,.7,.72]),bob:up(_,b,`rock_face`,2.38,[.7,.66,.66],1.5,!1),cable:function(e){return cp(new ln({color:4864038,metalness:0,roughness:.92}),e,e=>{e.fragmentShader=e.fragmentShader.replace(`#include <map_fragment>`,`#include <map_fragment>
  float rFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float twist = 0.5 + 0.5 * sin(P.z * 14.0 + P.x * 8.0 + fbm(P * 3.0, 3) * 4.0);
    diffuseColor.rgb *= 0.68 + 0.52 * twist;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.04, 0.03, 0.025), hotBand());
    rFrost = frostCover(P, 0.5, 0.6);
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), rFrost);
  }`).replace(`#include <roughnessmap_fragment>`,`#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.65, rFrost);`)},`hemp-rope`)}(_),portal:function(e){return cp(new ln({color:723208,metalness:0,roughness:.96}),e,()=>{},`portal-void`)}(_),bronze:function(e){return cp(new ln({color:5061924,metalness:.72,roughness:.46}),e,e=>{e.fragmentShader=e.fragmentShader.replace(`#include <map_fragment>`,`#include <map_fragment>
  float bFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float pat = mapr(fbm(P * 0.45, 4), 0.35, 0.72);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.24, 0.20), pat * 0.45);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08, 0.04, 0.03), hotBand() * 0.8);
    bFrost = frostCover(P, smoothstep(-0.1, 0.85, normalize(vWNormal).y), 0.4);
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), bFrost);
  }`).replace(`#include <roughnessmap_fragment>`,`#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.62, bFrost);`)},`bronze-obs`)}(_),lake:function(e){return cp(new ln({color:923680,metalness:.05,roughness:.08}),e,e=>{e.fragmentShader=e.fragmentShader.replace(`#include <map_fragment>`,`#include <map_fragment>
  float lRough = 0.08, lSpec = 1.0;
  vec3 lNormal = vec3(0.0, 1.0, 0.0), lEmis = vec3(0.0);
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float ice = smoothstep(-0.22, -0.68, uTemp);
    float deepIce = smoothstep(-0.55, -1.08, uTemp);
    float dry = smoothstep(0.22, 0.62, uTemp);
    float water = (1.0 - ice) * (1.0 - dry);
    float t = uDust.z * 6.0;
    // 液態水：深色清澈湖面＋微風細波法線＋強烈天空鏡面反射
    vec3 waterCol = vec3(0.025, 0.048, 0.068);
    float w1 = fbm(vec3(P.xy * 0.22 + vec2(t * 0.35, -t * 0.2), t * 0.08), 3);
    float w2 = fbm(vec3(P.xy * 0.65 - vec2(t * 0.25, t * 0.4), t * 0.12), 3);
    vec2 rip = vec2(w1 - 0.5, w2 - 0.5) * 0.075 * water;
    // 冰封湖面：裂冰混合風吹沙塵，極寒時與周圍荒原融為一體
    float iceN = fbm(P * 0.14, 4);
    float dustCover = mix(0.32, 0.78, deepIce) * (0.65 + 0.55 * iceN);
    vec3 iceBase = mix(vec3(0.46, 0.56, 0.66), vec3(0.30, 0.22, 0.16), dustCover);
    // 酷熱乾涸泥床：暗褐龜裂泥鹼，極高溫裂縫隱約泛紅
    float mudN = fbm(P * 0.25 + 4.0, 4);
    float ck = 1.0 - smoothstep(0.0, 0.08, voronoiEdge(P.xy * 0.32 + mudN * 0.5));
    vec3 dryCol = mix(vec3(0.18, 0.13, 0.09), vec3(0.05, 0.035, 0.03), ck * 0.75);
    dryCol = mix(dryCol, vec3(0.045, 0.035, 0.03), hotBand() * 0.6);
    diffuseColor.rgb = mix(mix(waterCol, iceBase, ice), dryCol, dry);
    lRough = mix(mix(0.06 + 0.05 * w1, mix(0.35, 0.82, dustCover), ice), 0.92, dry);
    lNormal = normalize(vec3(rip.x, 1.0, rip.y));
    // 鏡面湖水額外補菲涅耳天空反射（讓低俯角從原點看過去呈「晶瑩閃亮的鏡面」）
    if (water > 0.01) {
      vec3 V = normalize(cameraPosition - vWPos);
      vec3 R = reflect(-V, lNormal);
      float F = 0.04 + 0.96 * pow(1.0 - clamp(dot(V, lNormal), 0.0, 1.0), 4.0);
      vec3 refl = textureLod(uSkyCube, vec3(R.x, max(R.y, 0.02), R.z), 0.0).rgb;
      lEmis += refl * F * water * 0.72;
    }
    lEmis += vec3(0.85, 0.14, 0.015) * ck * smoothstep(0.45, 0.85, uTemp) * dry * 1.4;
  }`).replace(`#include <roughnessmap_fragment>`,`float roughnessFactor = lRough;`).replace(`#include <normal_fragment_maps>`,`normal = normalize((viewMatrix * vec4(lNormal, 0.0)).xyz);`).replace(`#include <emissivemap_fragment>`,`totalEmissiveRadiance += lEmis;`)},`lake`)}(_),wood:function(e){return cp(new ln({color:3878692,metalness:0,roughness:.92}),e,e=>{e.fragmentShader=e.fragmentShader.replace(`#include <map_fragment>`,`#include <map_fragment>
  float wFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float bark = fbm(vec3(P.xy * 6.0, P.z * 1.4), 4);
    diffuseColor.rgb *= 0.65 + 0.75 * bark;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.025, 0.02), hotBand());
    wFrost = frostCover(P, smoothstep(-0.1, 0.85, normalize(vWNormal).y), 0.55);
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), wFrost);
  }`).replace(`#include <roughnessmap_fragment>`,`#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.65, wFrost);`)},`dead-wood`)}(_),fiber:function(e){return cp(new ln({color:8020552,metalness:0,roughness:.88,side:2}),e,e=>{e.fragmentShader=e.fragmentShader.replace(`#include <map_fragment>`,`#include <map_fragment>
  float fFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float grain = fbm(P * 8.0, 4);
    diffuseColor.rgb *= 0.72 + 0.55 * grain;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.04, 0.03, 0.025), hotBand());
    fFrost = frostCover(P, smoothstep(0.0, 0.9, abs(normalize(vWNormal).y)), 0.5);
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), fFrost);
  }`).replace(`#include <roughnessmap_fragment>`,`#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.62, fFrost);`)},`dry-fiber`)}(_),rock:function(e,t){let n=new ln({roughness:1,metalness:0}),r={rockD:{value:ep(`rock_face_03`,`diff`,t)},rockR:{value:ep(`rock_face_03`,`rough`,t)}};return cp(n,e,e=>{Object.assign(e.uniforms,r),e.vertexShader=e.vertexShader.replace(`#include <common>`,`#include <common>
varying vec3 vLocal;
varying vec3 vLocalN;
varying float vRnd;
varying float vBase;`).replace(`#include <begin_vertex>`,`#include <begin_vertex>
        vLocal = position; vLocalN = normal;
        vRnd = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        vBase = (mat3(instanceMatrix) * position).y;   // 相對岩塊落地點的高度（公尺）`),e.fragmentShader=e.fragmentShader.replace(`//__MAT_DECL__`,`
uniform sampler2D rockD, rockR;
varying vec3 vLocal; varying vec3 vLocalN; varying float vRnd; varying float vBase;
vec4 triplanar(sampler2D t, vec3 p, vec3 w) {
  return texture2D(t, p.yz) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z;
}`).replace(`#include <map_fragment>`,`
  vec3 rp = (vLocal + vRnd * 37.0) / 1.2;
  vec3 tw = pow(abs(normalize(vLocalN)), vec3(4.0)); tw /= (tw.x + tw.y + tw.z);
  vec3 rc = triplanar(rockD, rp, tw).rgb * vec3(0.95, 0.72, 0.58);
  vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y), Nw = normalize(vWNormal);
  // 層理（沉積岩水平紋）＋大小兩級凹凸；每塊岩石深淺與色相不同
  float strata = fbm(vec3(vLocal.xy * 0.7, vLocal.z * 9.0 + vRnd * 20.0), 4);
  float rLum = 0.8 * dot(rc, vec3(0.3, 0.59, 0.11)) + 0.7 * fbm(vLocal * 3.0, 6) + 0.6 * fbm(vLocal * 11.0 + 4.0, 4) + 0.5 * strata;
  rc *= mix(vec3(0.72, 0.66, 0.64), vec3(1.18, 1.08, 0.98), vRnd) * mix(0.66, 1.22, mapr(strata, 0.3, 0.7));
  rc *= mix(0.6, 1.0, mapr(fbm(vLocal * 5.0 + 8.0, 4), 0.32, 0.52));                                   // 凹處積垢
  float sand = max(smoothstep(0.55, 0.95, Nw.y) * 0.75 * mapr(fbm(P * 1.6, 4), 0.35, 0.6),              // 頂面積沙
                   mapr(vBase + 0.35 * fbm(P * 2.5, 3), 0.42, 0.12) * 0.85);                            // 落地處埋沙
  rc = mix(rc, vec3(0.27, 0.17, 0.11), sand);
  rc = mix(rc, vec3(0.055, 0.042, 0.036) * (0.5 + 2.0 * lum3(rc)), hotBand());
  float rFrost = frostCover(P, smoothstep(-0.15, 0.85, Nw.y), 1.0 - mapr(rLum, 0.7, 1.4));
  diffuseColor.rgb = mix(rc, frostCol(P), rFrost);
  float gRough = mix(triplanar(rockR, rp, tw).r, 0.6, rFrost);`).replace(`#include <roughnessmap_fragment>`,`float roughnessFactor = gRough;`).replace(`#include <normal_fragment_maps>`,`
  {  // 亮度凹凸（Blender：Bump strength 0.8、distance 0.03），以螢幕空間導數計算
    vec3 vSigmaX = dFdx(-vViewPosition), vSigmaY = dFdy(-vViewPosition);
    vec3 vN = normal;
    vec3 R1 = cross(vSigmaY, vN), R2 = cross(vN, vSigmaX);
    float fDet = dot(vSigmaX, R1) * faceDirection;
    vec2 dH = vec2(dFdx(rLum), dFdy(rLum)) * 0.045 * (1.0 - smoothstep(0.03, 0.12, length(fwidth(vLocal))));   // 像素大於紋理時淡出，遠處小石不閃爍
    // 高度單位為公尺（Blender 0.8 × 0.03；加強到 0.045，岩面原本像塑膠）
    vec3 vGrad = sign(fDet) * (dH.x * R1 + dH.y * R2);
    normal = normalize(abs(fDet) * vN - vGrad);
  }`)},`rock`)}(_,b)},I=[],le=[],ue=[],de=[],L=null;oe.scene.traverse(e=>{e.isMesh&&e.name.startsWith(`Ground`)&&(L=e)});for(let e of eh(L.geometry)){let t=new M(e,F.ground);t.name=`GroundChunk`,t.renderOrder=-1+Math.min(e.boundingSphere.center.length()/2e4,.99),L.parent.add(t),de.push({obj:t,center:e.boundingSphere.center,radius:e.boundingSphere.radius,range:500})}L.removeFromParent(),L.geometry.dispose(),oe.scene.traverse(e=>{if(e.name.startsWith(`Pivot`)&&ue.push(e),!e.isMesh)return;let t=e.name;e.material=t.startsWith(`Ground`)?F.ground:t===`PyramidPortalVoid`||t.startsWith(`DryhousePortal`)?F.portal:t.startsWith(`Pyramid`)?F.pyramid:t.startsWith(`Dryhouse`)?F.dryhouse:t.startsWith(`Bronze`)?F.bronze:t===`Lake`?F.lake:t.startsWith(`DeadTree`)?F.wood:t.startsWith(`Dehydrated`)?F.fiber:t.startsWith(`Rope`)?F.cable:t.startsWith(`Bob`)?F.bob:F.tower,e.castShadow=t!==`Lake`,e.receiveShadow=!0,e.geometry.computeBoundsTree({maxDepth:64}),I.push(e),!t.startsWith(`Ground`)&&t!==`Lake`&&!t.startsWith(`Dehydrated`)&&le.push(e)}),ue.sort((e,t)=>e.name.localeCompare(t.name)),u.add(oe.scene);let R=function(e,t){let n=function(){let e=document.createElement(`canvas`);e.width=e.height=64;let t=e.getContext(`2d`),n=t.createRadialGradient(32,32,0,32,32,32);return n.addColorStop(0,`rgba(255,255,255,1)`),n.addColorStop(.24,`rgba(255,255,255,0.62)`),n.addColorStop(.58,`rgba(255,255,255,0.14)`),n.addColorStop(1,`rgba(255,255,255,0)`),t.fillStyle=n,t.fillRect(0,0,64,64),new me(e)}(),r=function(e){let t=new Float32Array(pp*3),n=new Float32Array(pp*3),r=137137,i=()=>(r=Math.imul(r,1664525)+0x3c6ef35f>>>0)/4294967296;for(let e=0;e<pp;e++)t[e*3]=(i()-.5)*mp,t[e*3+1]=i()*hp,t[e*3+2]=(i()-.5)*mp,n[e*3]=i(),n[e*3+1]=i(),n[e*3+2]=i();let a=new lt;a.setAttribute(`position`,new z(t,3)),a.setAttribute(`aRnd`,new z(n,3));let o=new S({transparent:!0,depthWrite:!1,uniforms:{uCam:{value:new J},uTime:{value:0},uStage:{value:new he},uHeight:{value:1080},uLight:{value:new J(.4,.45,.55)},uKnee:{value:1}},vertexShader:`
      attribute vec3 aRnd;
      uniform vec3 uCam;
      uniform float uTime, uHeight;
      uniform vec4 uStage;
      varying vec3 vRnd;
      varying float vFade;
      void main() {
        float spd = mix(1.45, 3.2, uStage.y) * mix(1.0, 0.72, uStage.z) * (0.75 + 0.5 * aRnd.x);
        float sway = (0.85 - 0.5 * uStage.y) * (0.5 + 0.5 * aRnd.x);
        vec3 p = position;
        p.y -= uTime * spd;
        p.x += sin(uTime * 0.9 + aRnd.y * 6.283) * sway + uTime * 0.7;
        p.z += cos(uTime * 0.7 + aRnd.z * 6.283) * sway;
        // 捲回鏡頭周圍的固定世界盒（鏡頭移動時雪花保持世界座標連貫，不跟著鏡頭瞬移）
        vec3 rel = mod(p - uCam + vec3(${(mp*.5).toFixed(1)}, 2.0, ${(mp*.5).toFixed(1)}), vec3(${mp.toFixed(1)}, ${hp.toFixed(1)}, ${mp.toFixed(1)}))
          - vec3(${(mp*.5).toFixed(1)}, 2.0, ${(mp*.5).toFixed(1)});
        vec3 wp = uCam + rel;
        vec4 mv = modelViewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mv;
        float dist = max(-mv.z, 0.5);
        // 乾冰雪片較大較厚重、氧氮雲母雪較薄細；螢幕尺寸嚴格封頂 ≤ 6.5 px，不致混成星點大光斑
        float sz = (0.042 + 0.032 * uStage.y - 0.008 * uStage.z) * (0.7 + 0.6 * aRnd.x);
        gl_PointSize = clamp(sz * uHeight / dist, 1.2, 6.5 * (uHeight / 1080.0));
        vRnd = aRnd;
        // 離鏡頭太近（< 1.8 m）與遠端盒緣淡出，不貼臉也不露邊界
        vFade = smoothstep(1.6, 3.8, dist) * smoothstep(${(mp*.5).toFixed(1)}, ${(mp*.34).toFixed(1)}, length(rel.xz))
          * smoothstep(-0.3, 0.6, wp.y);
      }`,fragmentShader:`
      uniform vec4 uStage;
      uniform float uTime, uKnee;
      uniform vec3 uLight;
      varying vec3 vRnd;
      varying float vFade;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = length(q);
        if (r > 0.5) discard;
        // 水雪：柔白圓片；乾冰：厚重灰暗凝塊；氧氮：薄透淡藍雲母片（隨相位微閃）
        float glint = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(uTime * (3.0 + 4.0 * vRnd.z) + vRnd.y * 25.0), 4.0);
        vec3 cWater = vec3(0.88, 0.92, 0.98) * max(uLight, vec3(0.14 * uKnee));
        vec3 cDry = vec3(0.11, 0.13, 0.17) * max(uLight * 0.6, vec3(0.08 * uKnee));
        vec3 cMica = vec3(0.55, 0.80, 1.0) * (0.28 + 0.62 * glint) * max(uLight * 0.9, vec3(0.20 * uKnee));
        float wSum = max(uStage.x + uStage.y + uStage.z, 1e-4);
        vec3 col = (cWater * uStage.x + cDry * uStage.y + cMica * uStage.z) / wSum;
        float shape = mix(smoothstep(0.5, 0.12, r), smoothstep(0.5, 0.25, r), uStage.y);
        float alpha = shape * vFade * uStage.w * mix(0.58, 0.82, uStage.y) * mix(1.0, 0.55, uStage.z);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
      }`}),s=new ne(a,o);return s.name=`NovelSnow`,s.frustumCulled=!1,s.renderOrder=4,e.add(s),{pts:s,mat:o}}(t),i=function(e,t,n){let r=t.novel??{},i=new H(1,.44,.09),a=new H(1,.36,.06),o=(t,r,i,a)=>(t??[]).map((t,o)=>{let s=new te({map:n,color:r.clone(),blending:2,depthWrite:!1,fog:!1}),c=new h(s);return c.position.set(t[0],t[1],t[2]),c.renderOrder=3,e.add(c),{sp:c,col:r,baseSize:i,gain:a,ph:o*2.37+.5}});return{torches:o(r.torches,i,5.2,6.5),campfires:o(r.campfires,a,3.2,4.2)}}(t,e,n),a=function(e,t){let n=t.novel?.lake;if(!n)return null;let[r,i,a]=n.center,o=[],s=[];for(let e=0;e<7;e++){let t=e/7*Math.PI*2+.4,c=e===0?0:.35+.38*(e*.618%1),l=r+Math.cos(t)*n.rx*c,u=a+Math.sin(t)*n.ry*c;o.push(l,i,u,55+45*(e*.37%1)),s.push(e*11.3,28+18*(e*.53%1))}let c=new P;c.setAttribute(`position`,new z(new Float32Array([-1,0,0,1,0,0,1,1,0,-1,1,0]),3)),c.setIndex([0,1,2,0,2,3]),c.setAttribute(`iBase`,new U(new Float32Array(o),4)),c.setAttribute(`iDat`,new U(new Float32Array(s),2)),c.instanceCount=7;let l=new S({transparent:!0,depthWrite:!1,side:2,uniforms:{uTime:{value:0},uSteam:{value:0},uCol:{value:new J(1,.96,.92)}},vertexShader:`
      attribute vec4 iBase; attribute vec2 iDat;
      varying vec2 vP; varying float vSeed;
      void main() {
        vec3 c = iBase.xyz + vec3(0.0, iBase.w * 0.5, 0.0);
        vec3 v = normalize(c - cameraPosition);
        vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), v));
        // 越往上越膨脹成蘑菇雲冠狀
        float swell = mix(0.55, 1.45, smoothstep(0.0, 0.85, position.y));
        vec3 wp = iBase.xyz + vec3(0.0, position.y * iBase.w, 0.0) + r * (position.x * iDat.y * swell);
        vP = position.xy; vSeed = iDat.x;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,fragmentShader:`
      uniform float uTime, uSteam; uniform vec3 uCol;
      varying vec2 vP; varying float vSeed;
      float h12(vec2 p) { vec3 a = fract(vec3(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
      float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h12(i), h12(i + vec2(1, 0)), f.x), mix(h12(i + vec2(0, 1)), h12(i + vec2(1, 1)), f.x), f.y); }
      void main() {
        vec2 q = vec2(vP.x, vP.y * 2.2 - uTime * 0.14 + vSeed);
        float n = 0.58 * vn(q * 2.4) + 0.42 * vn(q * 5.2 + 4.1);
        float colShape = exp(-vP.x * vP.x * mix(5.5, 2.2, vP.y));
        float cap = smoothstep(0.0, 0.16, vP.y) * (1.0 - smoothstep(0.45, 1.0, vP.y));
        float a = colShape * cap * smoothstep(0.28, 0.78, n) * uSteam * 0.48;
        if (a < 0.005) discard;
        gl_FragColor = vec4(uCol * (0.82 + 0.28 * vP.y), a);
      }`}),u=new M(c,l);return u.name=`LakeSteam`,u.frustumCulled=!1,u.renderOrder=3,e.add(u),{mesh:u,mat:l}}(t,e),o=(e,t)=>1+.12*Math.sin(7.7*e+t)+.08*Math.sin(14.3*e+2.1*t);return{update:function(t,n,s,c,l,u,d){let f=1/Math.max(c,.001),p=function(e){let t=-e,n=fp(t,.32,.52)*(1-fp(t,.72,.88)),r=fp(t,.7,.84)*(1-fp(t,.98,1.1)),i=fp(t,.94,1.04)*(1-.82*fp(t,1.12,1.24));return{water:n,dryIce:r,mica:i,total:dp(n+r+i)}}(t.temp),m=(d.snow??1)*p.total;if(r.pts.visible=m>.005,r.pts.visible){let e=r.mat.uniforms;e.uCam.value.copy(n.position),e.uTime.value=s,e.uStage.value.set(p.water,p.dryIce,p.mica,m),e.uHeight.value=u,e.uKnee.value=f;let i=Math.min((t.energy[0]+t.energy[1]+t.energy[2])*.12,1.2);e.uLight.value.set(.35+i,.4+i,.5+i)}let h=d.fires??1,g=h*function(e,t){return fp(e,.12,.55)*(1-fp(-t,.9,1.12))*(1-fp(t,.55,.78))}(t.night,t.temp),_=h*function(e,t,n){return(1-fp(e,t-.15,t+.08))*fp(n,.18,.65)}(t.t,e.stable_end,t.night),v=2*Math.tan(q.degToRad(n.fov)/2)/Math.max(u,1),y=(e,t,r)=>{for(let i of e){if(i.sp.visible=t>.005,!i.sp.visible)continue;let e=i.sp.position.distanceTo(n.position),a=Math.exp(-e/Math.max(l,500));i.sp.scale.setScalar(Math.max(i.baseSize,e*v*r)),i.sp.material.color.copy(i.col).multiplyScalar(i.gain*t*f*o(s,i.ph)*(.35+.65*a))}};if(y(i.torches,g,7),y(i.campfires,_,4.5),a){let e=(d.steam??1)*function(e){return fp(e,.24,.62)}(t.temp);if(a.mesh.visible=e>.005,a.mesh.visible){a.mat.uniforms.uTime.value=s,a.mat.uniforms.uSteam.value=e;let n=fp(t.night,.15,.75),r=.78*f,i=.34*f;a.mat.uniforms.uCol.value.set(q.lerp(+r,+i,n),q.lerp(.84*r,.26*i,n),q.lerp(.68*r,.09*i,n))}}},snow:r,fires:i,steam:a}}(t,u),ge=new Float32Array(se),_e=0;t.rock_counts.forEach((e,t)=>{let n=N.scene.getObjectByName(`Rock${t}`).geometry;n.computeBoundsTree();for(let t of th(n,F.rock,ge,_e,e))t.castShadow=t.receiveShadow=!0,de.push({obj:t,center:t.boundingSphere.center,radius:t.boundingSphere.radius,range:250}),u.add(t),I.push(t),le.push(t);_e+=16*e}),function(e,t){let n=1024,r=op.half.value,i=new re(-r,r,r,-r,0,400);i.position.set(0,200,0),i.up.set(0,0,-1),i.lookAt(0,0,0);let a=()=>new mr(n,n,{type:V}),o=a(),s=a(),c=[];t.traverse(e=>{(e.isMesh||e.isLight)&&!e.isInstancedMesh&&e.visible&&(e.visible=!1,c.push(e))});let l=t.environment;t.overrideMaterial=new fe({color:0xffffff}),t.environment=null,e.setRenderTarget(o),e.clear(),e.render(t,i),t.overrideMaterial.dispose(),t.overrideMaterial=null,t.environment=l;for(let e of c)e.visible=!0;let u=new uo(new S({uniforms:{t:{value:o.texture}},vertexShader:`varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,fragmentShader:`uniform sampler2D t; varying vec2 vUv; void main() { vec2 uv = vec2(vUv.x, 1.0 - vUv.y); float n = 0.0, w = 0.0;
      for (int i = 0; i < 64; i++) { float r = sqrt((float(i) + 0.5) / 64.0), an = float(i) * 2.39996; vec2 d = vec2(cos(an), sin(an)) * r;
        n += texture2D(t, uv + d * 3.0 / ${n}.0).r * 0.6 + texture2D(t, uv + d * 9.0 / ${n}.0).r * 0.4; w += 1.0; }
      gl_FragColor = vec4(vec3(min(n / w * 1.3, 1.0)), 1.0); }`,toneMapped:!1}));e.setRenderTarget(s),u.render(e),e.setRenderTarget(null),u.material.dispose(),u.dispose(),o.dispose(),op.map.value=s.texture}(l,u);let et=l.getPixelRatio(),tt=a,{composer:nt,lens:k,bloom:j,dof:it,renderAccum:at}=os(l,u,d,i*et,a*et,{dof:n});k.uniforms.uContrast.value=1.14,k.uniforms.uDispersion.value=.003,k.uniforms.uVignette.value=.38,k.uniforms.uGrain.value=.05,j.strength=.22,j.radius=.8;let ot=n?Math.max(1,Math.round(+(r.get(`mb`)||1))):1;k.uniforms.uAspect.value=i/a;let st=new mn(l),ct=null,W=new _m(d,s,I,le),G={envEvery:3,nightEV:1.9,nightFill:.06,dust:1,haze:1,heat:1,dof:!0,ice:1,thin:1,ember:1,sunAtmo:1,dual:1,flyHalo:1,snow:1,fires:1,steam:1},dt=0,ft=-1,pt=0,mt=new J,ht=e=>{let n=2*Math.atan(t.sensor_width_mm/2/e);return q.radToDeg(2*Math.atan(Math.tan(n/2)/d.aspect))},K={sigma:0,height:80,mix:0,tint:new J,haze:1,thin:1,ice:1,flyHalo:1,ember:1,sunAtmo:1,dual:1},gt=new J(1.22,.97,.72),_t=new J(1.45,.9,.55),en=new J(.9,1,1.15),tn=g.domeMat.uniforms.uSunCol.value,nn=new J;return m(.94,`編譯著色器…`),await Promise.all(_f),m(1,`就緒`),{meta:t,sky:g,csm:_,sunLights:v,nightLight:y,composer:nt,lens:k,bloom:j,dof:it,renderAccum:at,player:W,opts:G,novelFx:R,MB:ot,SHUTTER:rh,setLens:function(e){e!==ft&&(d.fov=ht(e),d.updateProjectionMatrix(),_.updateFrustums(),ft=e)},setFreeLens:function(){ft!==0&&(d.fov=70,d.updateProjectionMatrix(),_.updateFrustums(),ft=0)},applyState:function(e,n,r){d.updateMatrixWorld(),function(){for(let e of de)e.obj.castShadow=e.center.distanceTo(d.position)-e.radius<e.range}(),ip.value=e.temp,g.update(e,d);let i=e.dark;g.domeMat.uniforms.uStars.value*=2**(-G.nightEV*i),y.intensity=G.nightFill*i;let a=0;for(let t=1;t<3;t++)e.energy[t]>e.energy[a]&&(a=t);e.energy[a]>1.2*e.energy[dt]&&(dt=a);for(let t=0;t<3;t++){let n=v[t];n.intensity=t===dt?0:e.energy[t],n.position.copy(d.position).addScaledVector(e.sunDir[t],1e3),n.target.position.copy(d.position)}_.lightDirection.copy(e.sunDir[dt]).negate();let o=q.clamp(q.radToDeg(e.ang[dt])*.3,1,3);for(let t of _.lights)t.color.copy(v[dt].color),t.intensity=e.energy[dt],t.shadow.radius=o;_.update(),l.toneMappingExposure=2**(e.ev+nh+G.nightEV*i),j.threshold=2.2/l.toneMappingExposure;let s=function(e,n){let r=q.clamp((-.3-e.temp)/.9,0,1),i=q.clamp((e.temp-.1)/.5,0,1),a=1-G.thin*(1-uf(e.temp)),o=G.haze*Math.max(...[0,1,2].map(t=>ff(e,t,-1)));if(K.haze=G.haze,K.thin=G.thin,K.ice=G.ice,K.flyHalo=G.flyHalo,K.ember=G.ember,K.sunAtmo=G.sunAtmo,K.dual=G.dual,mf.hazeLength.value=t.haze_length/a,K.sigma=G.dust*(1+.6*i+.6*o-.45*r)*a/2200,K.mix=.6*(1-.5*e.night),K.tint.copy(gt).lerp(_t,i).lerp(en,r),G.dual>.001){nn.set(0,0,0);let t=0;for(let n=0;n<3;n++){let r=Math.min(e.flux[n],4)*q.smoothstep(e.sunDir[n].y,-.15,.35);nn.addScaledVector(tn[n],r),t+=r}if(t>.02){nn.multiplyScalar(1/t);let e=.2126*nn.x+.7152*nn.y+.0722*nn.z;e>.05&&(nn.multiplyScalar(1/e),K.tint.lerp(nn,.42*G.dual*(1-i*.7)))}}return ap.value.set(K.sigma,K.height,n/t.fps*.15,0),i}(e,n),c=n/t.fps;g.setLook(e,d,l.toneMappingExposure,c,K);let f=k.uniforms;d.getWorldDirection(mt).setY(0).normalize(),f.uHorizon.value=mt.multiplyScalar(1e3).add(d.position).project(d).y*.5+.5,f.uHeat.value=G.heat*.0011*s,f.uTime.value=c,f.uSaturation.value=1.15-.25*i,function(){if(!it)return;it.enabled=G.dof;let e=l.getPixelRatio(),n=t.sensor_width_mm/1e3/d.aspect,r=n/2/Math.tan(q.degToRad(d.fov)/2),i=it.uniforms;i.uFocus.value=3,i.uNearOnly.value=1,i.uK.value=r/ih*r/2/n*tt*e,i.uMaxR.value=6*tt*e/1080,i.uMinC.value=.6,i.uNear.value=d.near,i.uFar.value=d.far}(),r&&(mf.skyCube.value=g.renderCube(l),ct=st.fromCubemap(mf.skyCube.value,ct),u.environment=ct.texture);let p=t.pendulum;ue.forEach((e,r)=>{e.rotation.x=q.degToRad(p.amp_deg)*Math.sin(2*Math.PI*n/(p.period_s*t.fps)+r*p.phase_step)});let m=l.getPixelRatio();R.update(e,d,c,l.toneMappingExposure,mf.hazeLength.value,tt*m,G)},setSunColors:function(e){g.setSunColors(e),v.forEach((n,r)=>n.color.set(...(e??t.sun_colors)[r]))},shouldEnv:function(e=!1){return pt++%(n?1:G.envEvery)===0||!ct||e},onResize:function(e=innerWidth,t=innerHeight){tt=t,k.uniforms.uAspect.value=e/t,ft>0&&(d.fov=ht(ft),d.updateProjectionMatrix()),_.updateFrustums()},getShadowSun:()=>dt,setShadowSun:e=>{dt=e}}}var lh=Object.freeze({observer:Object.freeze({axis:[.06392317943051161,-.006216271810362519,-.9979354613882976],e1:[0,-.9999805995212596,.006229011245943396],e2:[-.9979548221896092,-.0003981782035491144,-.06392193929022805],omega:11.781212754482652,lat:.4363323129985824}),fluxUnit:.1801507250232896,groundRef:.279467954987612,lumRef:.56079423,sunGain:4}),$=Object.freeze({spinScale:1,latDeg:25}),uh=Math.PI/180;function dh(e=$){let t=e?.spinScale??$.spinScale,n=e?.latDeg??$.latDeg;return{...lh.observer,omega:lh.observer.omega*t,lat:n*uh}}function fh(e,t,n,r,i,a,o=0){let s=Math.sqrt(n[r]/i),c=Math.cos(a),l=Math.sin(a),u=Math.cos(o),d=Math.sin(o),[f,p,m]=e[r],[h,g,_]=t[r];return{p:[f+i*c,p+i*l*u,m+i*l*d],v:[h-s*l,g+s*c*u,_+s*c*d]}}var ph=Object.freeze([{id:`chaotic_era`,name:`原著亂紀元`,summary:`恆紀元轉入甩出、冰封與巨日`,make:function(){return{init:{mass:[1.000613,1.002454,1.001385],temp:[...pr],pos:[[1.084422,-856e-6,.002208],[-.588889,-.344956,-283e-6],[-.494069,.346179,-.001924],[-.67553,.754867,-.005259]],vel:[[-.010908,.469374,-676e-6],[-1.078933,-.126421,-.002621],[1.090959,-.342458,.003299],[2.139449,.220716,.122225]]},params:{...or},observer:{...$}}}},{id:`figure8`,name:`8 字形解`,summary:`三等質量經典週期軌道`,make:function(){return{init:function(){let e=[-.97000436,.24308753,0],t=[-.93240737,-.86473146,0],n=t.map(e=>-e/2),r=[1,1,1],i=[e,e.map(e=>-e),[0,0,0]],a=[n,[...n],t],o=rn(i,a,r,0,.2,Math.PI);return{mass:r,temp:[...pr],pos:[...i,o.p],vel:[...a,o.v]}}(),params:{...or},observer:{...$}}}},{id:`moth1`,name:`飛蛾解 Moth I`,summary:`對稱週期解與緊密擾動`,make:function(){let e=[1,1,1],t=.464445,n=.39606,r=[[-1,0,0],[1,0,0],[0,0,0]],i=[[t,n,0],[t,n,0],[-2*t,-2*n,0]],a=fh(r,i,e,0,.18,.6,.08);return{init:{mass:e,temp:[6200,4200,9200],pos:[...r,a.p],vel:[...i,a.v]},params:{...or},observer:{...$}}}},{id:`butterfly1`,name:`蝴蝶解`,summary:`高偏心率對稱交叉軌道`,make:function(){let e=[1,1,1],t=.306893,n=.125507,r=[[-1,0,0],[1,0,0],[0,0,0]],i=[[t,n,0],[t,n,0],[-2*t,-2*n,0]],a=fh(r,i,e,0,.28,2.2,.05);return{init:{mass:e,temp:[5800,3800,8600],pos:[...r,a.p],vel:[...i,a.v]},params:{...or},observer:{...$}}}},{id:`binary_distant`,name:`雙星＋遠星`,summary:`長恆紀元與週期熱擾動`,make:function(){let e=1.85,t=2.3000000000000003,n=Math.sqrt(e/1.15),r=Math.sqrt(t/3.4),i=-.19565217391304346*r,a=e/t*r,o=12*uh,s=[[-.6652173913043478-.85/e*1.15,0,0],[-.04359576968272627,0,0],[2.7347826086956517,0,0]],c=[[0,i-.85/e*n,0],[0,i+1/e*n,0],[0,a*Math.cos(o),a*Math.sin(o)]],l=[1,.85,.45],u=fh(s,c,l,0,.34,1.1,.06);return{init:{mass:l,temp:[6200,4800,3400],pos:[...s,u.p],vel:[...c,u.v]},params:{...or,containR:4.5},observer:{...$}}}},{id:`three_suns`,name:`三日凌空`,summary:`三輪太陽近距同掛天際`,make:function(){let e=[1,.9,1.1],t=[0,1,2].map(e=>{let t=e*2*Math.PI/3+.35;return[.48*Math.cos(t),.48*Math.sin(t),(e-1)*.08]}),n=t.map(([e,t],n)=>[-1.05*t,1.05*e,n===1?.12:-.06]),r=e[0]+e[1]+e[2];for(let i of[t,n])for(let t=0;t<3;t++){let n=i.reduce((n,r,i)=>n+e[i]*r[t],0)/r;i.forEach(e=>{e[t]-=n})}let i=[.92,-.18,.05],a=[.35,1.55,.08];return{init:{mass:e,temp:[5800,3900,9e3],pos:[...t,i],vel:[...n,a]},params:{...or},observer:{...$}}}},{id:`random`,name:`隨機束縛`,summary:`每次生成新三體初值`,make:function(e=Math.random){return{init:hr(e),params:{...or},observer:{...$}}}}]);function mh(e,t=Math.random){let n=ph.find(t=>t.id===e)??ph[0];return{id:n.id,...n.make(t)}}function hh(e){let t=function(e){let t=[],n=(e,n)=>(t.push({key:e,msg:n}),NaN),r=(e,t,r,i,a)=>{let o=ni(t);return Number.isFinite(o)?i(o)?o:n(e,`${r}${a}`):n(e,`${r}不是數字`)},i=e.mass.map((e,t)=>r(`mass.${t}`,e,`${gr[t]}的質量`,e=>e>0&&e<=_r.mass,`要大於 0 且不超過 ${_r.mass}`)),a=e.temp.map((e,t)=>r(`temp.${t}`,e,`${gr[t]}的溫度`,e=>e>=lr[0]&&e<=lr[1],`要在 ${lr[0]} 到 ${lr[1]} K 之間`)),[o,s]=[`pos`,`vel`].map(t=>e[t].map((e,n)=>e.map((e,i)=>r(`${t}.${n}.${i}`,e,`${gr[n]}的${ei[t]} ${`xyz`[i]} `,e=>Math.abs(e)<=_r[t],`要在 ±${_r[t]} 之間`)))),c={contain:e.contain};for(let[t,[n,i,a]]of Object.entries(ti))c[t]=e.contain?r(t,e[t],n,e=>e>=i&&e<=a,`要在 ${i} 到 ${a} 之間`):or[t];if(!t.length)for(let e=0;e<3;e++)for(let t=e+1;t<4;t++){let r=Math.hypot(...o[e].map((e,n)=>e-o[t][n])),a=t<3?ur(i[e])+ur(i[t]):ar*ur(i[e]);r<=a&&n(`pos.${t}.0`,`${gr[e]}與${gr[t]}重疊，距離要大於 ${a.toFixed(3)}`)}return{init:{mass:i,temp:a,pos:o,vel:s},params:c,errors:t}}(e),n=[...t.errors],r=e.spinScale??$.spinScale,i=e.latDeg??$.latDeg,a=String(r).trim()===``?NaN:Number(r),o=String(i).trim()===``?NaN:Number(i);return(!Number.isFinite(a)||a<.1||a>4)&&n.push({key:`spinScale`,msg:`自轉倍率要在 0.1 到 4 之間`}),(!Number.isFinite(o)||o<-85||o>85)&&n.push({key:`latDeg`,msg:`觀測緯度要在 -85° 到 85° 之間`}),{...t,observer:{spinScale:a,latDeg:o},errors:n}}var gh=e=>+Number(e).toFixed(5);function _h({init:e,params:t,observer:n=$,preset:r=null}){return{v:1,...r?{preset:r}:{},m:e.mass.map(gh),T:e.temp.map(e=>Math.round(e)),p:e.pos.map(e=>e.map(gh)),u:e.vel.map(e=>e.map(gh)),c:t.contain?[gh(t.containR),gh(t.containK),gh(t.containDamp)]:0,o:[gh(n.spinScale??1),gh(n.latDeg??25)]}}function eg(e){if(!e||typeof e!=`object`)return{errors:[{key:`json`,msg:`組態格式錯誤`}]};let t=e.c,n=t!==0&&t!==!1,[r,i,a]=Array.isArray(t)?t:[or.containR,or.containK,or.containDamp],[o,s]=Array.isArray(e.o)?e.o:[$.spinScale,$.latDeg];return!Array.isArray(e.m)||e.m.length!==3||!Array.isArray(e.T)||e.T.length!==3||!Array.isArray(e.p)||e.p.length!==4||!Array.isArray(e.u)||e.u.length!==4?{errors:[{key:`json`,msg:`缺少必要天體欄位（m / T / p / u）`}]}:{...hh({mass:e.m,temp:e.T,pos:e.p,vel:e.u,contain:n,containR:r,containK:i,containDamp:a,spinScale:o,latDeg:s}),preset:typeof e.preset==`string`?e.preset:null}}var tg=[253,333],ng=100,rg=-50,ig=1,ag=1.15,og=.25,sg=480,cg=36,lg=.025,ug=Object.freeze({stable:{label:`恆紀元`,color:`#5ec9a7`},chaotic:{label:`亂紀元`,color:`#d9a45b`},hot:{label:`亂紀元・酷熱`,color:`#eb6c48`},triple:{label:`三日凌空`,color:`#ff4f38`},cold:{label:`亂紀元・嚴寒`,color:`#6ba8e5`},flying:{label:`亂紀元・飛星`,color:`#7b84c7`},crashed:{label:`行星墜毀`,color:`#ff3b30`},ejected:{label:`行星甩出`,color:`#8f98a8`}}),dg=class{constructor(){this.reset(1)}reset(e=1){this.heat=Math.max(e,1e-4),this.host=-1,this.held=1,this.totalT=0,this.eraTime={stable:0,chaotic:0,hot:0,cold:0,flying:0,triple:0},this.stableStreak=0,this.longestStable=0,this.hostChanges=0,this.lastEra=null,this.lastSampleT=-1/0,this.history=[],this.events=[],this.crashedLogged=!1,this.ejectedLogged=!1,this.tripleLogged=!1,this.latest={t:0,tempK:288*this.heat**.25,tempC:288*this.heat**.25-273.15,flux:0,sunDists:[1,1,1],radii:[1,1,1],drift:0,eraKind:`chaotic`,eraLabel:ug.chaotic.label,host:-1,stable:!1}}pushEvent(e,t,n){this.events.unshift({t:e,kind:t,text:n}),this.events.length>cg&&(this.events.length=cg)}step({sim:e,stars:t,h:n}){let r=e.t,i=e.crashed>=0,a=!i&&e.ejected(),o=[0,1,2].map(t=>e.sunDistance(t)),s=e.radii(),c=e.drift(),l=0;if(!i){let i=[0,1,2].map(t=>e.m[t]/(o[t]*o[t])),a=i.indexOf(Math.max(...i));for(let e=0;e<3;e++)l+=t.gain[e]/(o[e]*o[e]);this.heat+=(l-this.heat)*n/ii,this.host>=0&&a!==this.host&&(this.hostChanges++,this.pushEvent(r,`chaotic`,`主星易手：${gr[this.host]} → ${gr[a]}`)),this.held=this.host<0||a===this.host?this.held+n:0,this.host=a}let u=288*Math.max(this.heat,1e-6)**.25,d=u-273.15,f=!i&&!a&&this.held>=1&&u>tg[0]&&u<tg[1],p=!i&&!a&&function(e){let{x:t}=e,n=t[9],r=t[10],i=t[11],a=[];for(let e=0;e<3;e++){let o=t[e*3]-n,s=t[e*3+1]-r,c=t[e*3+2]-i,l=Math.hypot(o,s,c);if(l>ag||l<1e-6)return!1;a.push([o/l,s/l,c/l])}for(let e=0;e<3;e++)for(let t=e+1;t<3;t++)if(a[e][0]*a[t][0]+a[e][1]*a[t][1]+a[e][2]*a[t][2]<og)return!1;return!0}(e),m=!i&&o.some((e,n)=>Math.asin(Math.min(t.radius[n]/Math.max(e,1e-6),1))>5*Math.PI/180),h=!i&&o.every(e=>e>ig),g=`chaotic`,_=ug.chaotic.label;i?(g=`crashed`,_=`三體星墜入${gr[e.crashed]}`):a?(g=`ejected`,_=`三體星被甩出深空`):p?(g=`triple`,_=ug.triple.label):f?(g=`stable`,_=ug.stable.label):m||d>=ng?(g=`hot`,_=m?`亂紀元・巨日`:ug.hot.label):h?(g=`flying`,_=d<=rg?`亂紀元・飛星，嚴寒`:ug.flying.label):d<=rg&&(g=`cold`,_=ug.cold.label),!i&&!a&&(this.totalT+=n,this.eraTime[g]=(this.eraTime[g]??0)+n,g===`stable`?(this.stableStreak+=n,this.stableStreak>this.longestStable&&(this.longestStable=this.stableStreak)):(this.lastEra===`stable`&&this.stableStreak>=.25&&this.pushEvent(r,`chaotic`,`恆紀元結束（持續 Δt = ${this.stableStreak.toFixed(2)}）`),this.stableStreak=0)),i&&!this.crashedLogged?(this.crashedLogged=!0,this.pushEvent(r,`crashed`,`三體星墜入${gr[e.crashed]}，文明毀滅`)):a&&!this.ejectedLogged?(this.ejectedLogged=!0,this.pushEvent(r,`ejected`,`三體星脫離引力束縛，飛向深空`)):p&&!this.tripleLogged?(this.tripleLogged=!0,this.pushEvent(r,`triple`,`三日凌空（地表約 ${Math.round(d)} °C）`)):p||(this.tripleLogged=!1),this.lastEra!==g&&this.lastEra!==null&&!i&&!a&&(g===`stable`?this.pushEvent(r,`stable`,`進入恆紀元`):g===`hot`&&this.lastEra!==`triple`?this.pushEvent(r,`hot`,`酷熱期（約 ${Math.round(d)} °C）`):(g===`cold`||g===`flying`)&&this.pushEvent(r,g,`${_}（約 ${Math.round(d)} °C）`)),this.lastEra=g,this.latest={t:r,tempK:u,tempC:d,flux:l,sunDists:o,radii:s,drift:c,eraKind:g,eraLabel:_,host:this.host,stable:f,rSun:nr},(r-this.lastSampleT>=lg||this.history.length===0)&&(this.lastSampleT=r,this.history.push({t:r,tempC:d,flux:l,sunDists:[...o],drift:Math.abs(c),eraKind:g}),this.history.length>sg&&this.history.shift())}summary(){let e=this.totalT||1,t=t=>this.totalT>0?(this.eraTime[t]??0)/e*100:0;return{...this.latest,totalT:this.totalT,stablePct:t(`stable`),hotPct:t(`hot`)+t(`triple`),coldPct:t(`cold`)+t(`flying`),chaoticPct:t(`chaotic`),stableStreak:this.stableStreak,longestStable:this.longestStable,hostChanges:this.hostChanges,history:this.history,events:this.events}}},fg=e=>String(+Number(e).toFixed(5)),pg=e=>`#${new H(...e).getHexString()}`;function mg({onSelectPreset:e,onApply:t,onPreviewEdit:n,onToggleRun:r,onReset:i,onResetView:a,onImportConfig:o,getConfig:s}){let c=document.createElement(`div`);c.id=`sim-ui`,c.innerHTML=`
    <a id="sim-back" href="./" aria-label="返回場景選單">← 選單</a>
    <div id="sim-top-tools">
      <button type="button" id="sim-panel-toggle" aria-expanded="true">參數</button>
      <button type="button" id="sim-dash-toggle" aria-expanded="true">儀表板</button>
    </div>

    <aside id="sim-panel" aria-label="模擬器參數">
      <header>
        <b>三體模擬器</b>
        <div class="sim-actions">
          <button type="button" data-act="run" title="暫停或繼續 (P)">暫停</button>
          <button type="button" data-act="reset" title="重跑目前初值">重跑</button>
          <button type="button" data-act="fold" aria-label="收合參數面板">收合</button>
        </div>
      </header>
      <div class="sim-body">
        <section class="sim-sec">
          <div class="sim-sec-head"><span>經典與情境預設</span></div>
          <div class="sim-presets">
            ${ph.map(e=>`<button type="button" data-preset="${e.id}" title="${e.summary}">${e.name}</button>`).join(``)}
          </div>
        </section>

        <section class="sim-sec">
          <div class="sim-sec-head"><span>天體初值</span><button type="button" class="sim-link" data-act="apply" hidden>套用變更</button></div>
          <div class="sim-bodies">
            ${gr.map((e,t)=>`
              <details class="sim-body-card" ${t===0?`open`:``}>
                <summary><i class="dot" data-dot="${t}"></i><span>${e}</span><small data-mini="${t}"></small></summary>
                <div class="sim-fields">
                  ${t<3?`<div class="row two"><span>質量</span><input inputmode="decimal" data-key="mass.${t}" aria-label="${e} 質量"><span>溫度 K</span><input inputmode="decimal" data-key="temp.${t}" aria-label="${e} 溫度"></div>`:``}
                  <div class="row"><span>位置 xyz</span>${[0,1,2].map(n=>`<input inputmode="decimal" data-key="pos.${t}.${n}" aria-label="${e} 位置 ${`xyz`[n]}">`).join(``)}</div>
                  <div class="row"><span>速度 xyz</span>${[0,1,2].map(n=>`<input inputmode="decimal" data-key="vel.${t}.${n}" aria-label="${e} 速度 ${`xyz`[n]}">`).join(``)}</div>
                </div>
              </details>
            `).join(``)}
          </div>
        </section>

        <section class="sim-sec">
          <details class="sim-body-card">
            <summary><span>行星觀測與邊界收束</span></summary>
            <div class="sim-fields">
              <div class="row two">
                <span>自轉倍率</span><input inputmode="decimal" data-key="spinScale" aria-label="行星自轉倍率">
                <span>緯度 °</span><input inputmode="decimal" data-key="latDeg" aria-label="觀測者緯度">
              </div>
              <label class="sim-check"><input type="checkbox" data-key="contain" checked>飛太遠時減速折返</label>
              <div class="row two">
                <span>半徑</span><input inputmode="decimal" data-key="containR" aria-label="收束半徑">
                <span>強度</span><input inputmode="decimal" data-key="containK" aria-label="收束強度">
              </div>
              <div class="row two">
                <span>阻尼</span><input inputmode="decimal" data-key="containDamp" aria-label="收束阻尼">
                <span></span><span></span>
              </div>
            </div>
          </details>
        </section>

        <section class="sim-sec sim-share">
          <button type="button" data-act="share">複製連結</button>
          <button type="button" data-act="export">匯出 JSON</button>
          <button type="button" data-act="import">匯入 JSON</button>
          <input type="file" accept="application/json,.json" data-file hidden>
        </section>
        <div class="sim-toast" role="status" aria-live="polite"></div>
        <p class="sim-note">非官方粉絲作品，與劉慈欣及《三體》版權方無關。</p>
      </div>
      <footer hidden>
        <div class="error" role="alert"></div>
        <button type="button" class="primary" data-act="apply-foot" hidden>套用並推演</button>
      </footer>
    </aside>

    <section id="sim-dash" aria-label="紀元儀表板">
      <header>
        <div class="dash-kpis">
          <div><span>恆紀元</span><b data-kpi="stable">0%</b></div>
          <div><span>最長恆紀元</span><b data-kpi="longest">0.00</b></div>
          <div><span>主星易手</span><b data-kpi="handoff">0</b></div>
        </div>
        <div class="dash-tabs" role="tablist">
          <button type="button" role="tab" data-tab="temp" aria-selected="true">溫度</button>
          <button type="button" role="tab" data-tab="dist" aria-selected="false">距離</button>
          <button type="button" role="tab" data-tab="log" aria-selected="false">事件</button>
        </div>
      </header>
      <div class="dash-ribbon" aria-label="紀元時間帶"><canvas data-canvas="ribbon"></canvas></div>
      <div class="dash-body">
        <div class="dash-pane" data-pane="temp">
          <canvas data-canvas="temp"></canvas>
          <div class="dash-foot"><span data-stat="temp-now">—</span><span class="muted">宜居帶 −20 ~ 60 °C</span></div>
        </div>
        <div class="dash-pane" data-pane="dist" hidden>
          <canvas data-canvas="dist"></canvas>
          <div class="dash-foot"><span data-stat="dist-now">—</span><span class="muted" data-stat="drift">漂移 0</span></div>
        </div>
        <div class="dash-pane" data-pane="log" hidden>
          <ul class="dash-log" data-log></ul>
        </div>
      </div>
    </section>

    <div id="sim-loader" hidden>
      <div class="loader-card">
        <div class="loader-title">載入三體星地表場景</div>
        <div class="loader-bar"><i data-bar></i></div>
        <div class="loader-msg" data-msg>準備中…</div>
      </div>
    </div>
  `,document.body.append(c);let l=e=>c.querySelector(e),u=l(`#sim-panel`),d=l(`#sim-dash`),f=l(`#sim-loader`),p=l(`#sim-panel-toggle`),m=l(`#sim-dash-toggle`),h=[...u.querySelectorAll(`[data-key]`)],g=Object.fromEntries(h.map(e=>[e.dataset.key,e])),_=[0,1,2,3].map(e=>u.querySelector(`[data-dot="${e}"]`)),v=[0,1,2,3].map(e=>u.querySelector(`[data-mini="${e}"]`)),y=[...u.querySelectorAll(`[data-preset]`)],b=u.querySelector(`[data-act="run"]`),ee=u.querySelector(`[data-act="reset"]`),x=[u.querySelector(`[data-act="apply"]`),u.querySelector(`[data-act="apply-foot"]`)],te=u.querySelector(`footer`),S=u.querySelector(`.error`),C=u.querySelector(`.sim-toast`),w=u.querySelector(`[data-file]`),ne=d.querySelector(`[data-kpi="stable"]`),re=d.querySelector(`[data-kpi="longest"]`),T=d.querySelector(`[data-kpi="handoff"]`),E=d.querySelector(`[data-stat="temp-now"]`),D=d.querySelector(`[data-stat="dist-now"]`),ie=d.querySelector(`[data-stat="drift"]`),O=d.querySelector(`[data-log]`),B=d.querySelector(`[data-canvas="ribbon"]`),A=d.querySelector(`[data-canvas="temp"]`),U=d.querySelector(`[data-canvas="dist"]`),ae=f.querySelector(`[data-bar]`),oe=f.querySelector(`[data-msg]`),V=`temp`,N=!1,P=0,se=[`#ffd18c`,`#ff732e`,`#99bfff`],ce=``,F=e=>{C.textContent=e,clearTimeout(P),P=setTimeout(()=>{C.textContent=``},2400)},I=e=>{u.classList.toggle(`closed`,!e),p.setAttribute(`aria-expanded`,String(e)),document.body.classList.toggle(`sim-panel-open`,e)},le=e=>{d.classList.toggle(`closed`,!e),m.setAttribute(`aria-expanded`,String(e))};I(innerWidth>=1080),le(innerWidth>=760),p.onclick=()=>I(u.classList.contains(`closed`)),m.onclick=()=>le(d.classList.contains(`closed`)),u.querySelector(`[data-act="fold"]`).onclick=()=>I(!1),b.onclick=()=>r(),ee.onclick=()=>i();for(let t of y)t.onclick=()=>e(t.dataset.preset);for(let e of x)e.onclick=()=>t(ue());for(let e of d.querySelectorAll(`[data-tab]`))e.onclick=()=>{V=e.dataset.tab;for(let t of d.querySelectorAll(`[data-tab]`))t.setAttribute(`aria-selected`,String(t===e));for(let e of d.querySelectorAll(`[data-pane]`))e.hidden=e.dataset.pane!==V};function ue(){let e=(e,t)=>[0,1,2].map(n=>g[`${e}.${t}.${n}`].value);return{mass:[0,1,2].map(e=>g[`mass.${e}`].value),temp:[0,1,2].map(e=>g[`temp.${e}`].value),pos:[0,1,2,3].map(t=>e(`pos`,t)),vel:[0,1,2,3].map(t=>e(`vel`,t)),contain:g.contain.checked,containR:g.containR.value,containK:g.containK.value,containDamp:g.containDamp.value,spinScale:g.spinScale.value,latDeg:g.latDeg.value}}let de=()=>{te.hidden=!N&&!S.textContent};function fe(e){N=e;for(let e of x)e.hidden=!N;de()}function L(e){for(let t of h){let n=e.some(e=>e.key===t.dataset.key);t.classList.toggle(`bad`,n),t.setAttribute(`aria-invalid`,String(n))}S.textContent=e.length?e[0].msg+(e.length>1?`（另有 ${e.length-1} 處）`:``):``;for(let t of x)t.disabled=e.length>0;de()}u.addEventListener(`input`,()=>{for(let e of[`containR`,`containK`,`containDamp`])g[e].disabled=!g.contain.checked;fe(!0);for(let e of y)e.setAttribute(`aria-pressed`,`false`);n(ue())}),u.querySelector(`[data-act="share"]`).onclick=async()=>{let e=function(e){let t=JSON.stringify(_h(e)),n=new TextEncoder().encode(t),r=``;for(let e of n)r+=String.fromCharCode(e);return btoa(r).replace(/\+/g,`-`).replace(/\//g,`_`).replace(/=+$/,``)}(s()),t=`${location.origin}${location.pathname}?scene=simulator#cfg=${e}`;history.replaceState(null,``,`?scene=simulator#cfg=${e}`);try{await navigator.clipboard.writeText(t),F(`已複製分享連結`)}catch{F(`已更新網址列連結`)}},u.querySelector(`[data-act="export"]`).onclick=()=>{let e=JSON.stringify(_h(s()),null,2),t=new Blob([e],{type:`application/json`}),n=document.createElement(`a`);n.href=URL.createObjectURL(t),n.download=`trisolaris-${s().preset||`custom`}.json`,n.click(),setTimeout(()=>URL.revokeObjectURL(n.href),1e3),F(`已匯出組態 JSON`)},u.querySelector(`[data-act="import"]`).onclick=()=>w.click(),w.onchange=async()=>{let e=w.files?.[0];if(w.value=``,e)try{let t=eg(JSON.parse(await e.text()));if(t.errors.length){F(t.errors[0].msg);return}o(t),F(`已匯入組態`)}catch{F(`無法解析 JSON 檔案`)}};let pe=document.querySelector(`#space-tools`),R=null;pe&&(R=document.createElement(`button`),R.type=`button`,R.id=`reset-view`,R.textContent=`重設視角 (R)`,R.onclick=()=>a(),pe.append(R));function z(e){let t=Math.min(devicePixelRatio||1,2),n=e.clientWidth||280,r=e.clientHeight||72,i=Math.round(n*t),a=Math.round(r*t);(e.width!==i||e.height!==a)&&(e.width=i,e.height=a);let o=e.getContext(`2d`);return o.setTransform(t,0,0,t,0,0),o.clearRect(0,0,n,r),{ctx:o,w:n,h:r}}return{populate:function({init:e,params:t,observer:n=$,preset:r=null}){for(let t=0;t<4;t++){if(t<3){g[`mass.${t}`].value=fg(e.mass[t]),g[`temp.${t}`].value=String(Math.round(e.temp[t]));let n=pg(fr(e.temp[t]));se[t]=n,_[t].style.background=n,v[t].textContent=`${fg(e.mass[t])}M · ${Math.round(e.temp[t])}K`}else _[3].style.background=pg(ds),v[3].textContent=`試驗行星`;for(let n of[`pos`,`vel`])e[n][t].forEach((e,r)=>{g[`${n}.${t}.${r}`].value=fg(e)})}g.contain.checked=!!t.contain;for(let e of[`containR`,`containK`,`containDamp`])g[e].value=fg(t[e]??or[e]),g[e].disabled=!t.contain;g.spinScale.value=fg(n.spinScale??$.spinScale),g.latDeg.value=fg(n.latDeg??$.latDeg);for(let e of y)e.setAttribute(`aria-pressed`,String(e.dataset.preset===r));L([]),fe(!1)},showErrors:L,setDirty:fe,updateDashboard:function(e,t,n){if(b.textContent=n?`已發散`:t?`暫停`:`繼續`,b.disabled=n,!d.classList.contains(`closed`)){if(ne.textContent=`${Math.round(e.stablePct)}%`,re.textContent=e.longestStable.toFixed(2),T.textContent=String(e.hostChanges),function(e){let{ctx:t,w:n,h:r}=z(B);if(!e.length)return;let i=e.length,a=n/Math.max(i,1);for(let n=0;n<i;n++)t.fillStyle=ug[e[n].eraKind]?.color??`#d9a45b`,t.fillRect(n*a,0,Math.ceil(a)+.5,r)}(e.history),V===`temp`)(function(e){let{ctx:t,w:n,h:r}=z(A);if(e.length<2)return;let i=-80,a=120;for(let t of e)t.tempC<i&&(i=t.tempC),t.tempC>a&&(a=t.tempC);let o=Math.max((a-i)*.1,10);i=Math.max(-273,i-o),a+=o;let s=e=>r-6-(e-i)/Math.max(a-i,1)*(r-12),c=s(60),l=s(-20);t.fillStyle=`rgba(94, 201, 167, 0.14)`,t.fillRect(0,Math.min(c,l),n,Math.abs(l-c));let u=s(0);u>4&&u<r-4&&(t.strokeStyle=`rgba(255,255,255,0.16)`,t.setLineDash([3,3]),t.beginPath(),t.moveTo(0,u),t.lineTo(n,u),t.stroke(),t.setLineDash([])),t.lineWidth=1.6;let d=e.length;for(let r=1;r<d;r++){let i=e[r-1],a=e[r];t.strokeStyle=ug[a.eraKind]?.color??`#e9a45a`,t.beginPath(),t.moveTo((r-1)/(d-1)*n,s(i.tempC)),t.lineTo(r/(d-1)*n,s(a.tempC)),t.stroke()}})(e.history),E.textContent=`目前 ${Math.round(e.tempC)} °C（照度 ${e.flux.toFixed(2)}×）`;else if(V===`dist`)(function(e){let{ctx:t,w:n,h:r}=z(U);if(e.length<2)return;let i=2;for(let t of e)for(let e of t.sunDists)e>i&&(i=Math.min(e,8));let a=e=>r-6-Math.min(e,i)/i*(r-12),o=a(1);t.strokeStyle=`rgba(255,255,255,0.18)`,t.setLineDash([3,3]),t.beginPath(),t.moveTo(0,o),t.lineTo(n,o),t.stroke(),t.setLineDash([]);let s=e.length;t.lineWidth=1.4;for(let r=0;r<3;r++){t.strokeStyle=se[r],t.beginPath();for(let i=0;i<s;i++){let o=i/(s-1)*n,c=a(e[i].sunDists[r]);i===0?t.moveTo(o,c):t.lineTo(o,c)}t.stroke()}})(e.history),D.textContent=e.sunDists.map((e,t)=>`${`ABC`[t]} ${e.toFixed(2)}`).join(` · `),ie.textContent=`漂移 ${Math.abs(e.drift).toExponential(1)}`;else{let t=e.events.length?`${e.events.length}:${e.events[0].t.toFixed(3)}:${e.events[0].text}`:`0`;t!==ce&&(ce=t,O.innerHTML=e.events.length?e.events.map(e=>`<li><i style="background:${ug[e.kind]?.color??`#d9a45b`}"></i><b>t=${e.t.toFixed(2)}</b><span>${e.text}</span></li>`).join(``):`<li class="empty">尚未發生紀元轉換事件</li>`)}}},setLoading:function(e,t=0,n=``){f.hidden=!e,e&&(ae.style.width=`${Math.round(Math.max(0,Math.min(1,t))*100)}%`,oe.textContent=n||`載入中…`)},setPanelOpen:I,setDashOpen:le,readRaw:ue,showToast:F}}var hg=`scenes/chaotic_era/`,gg=20,_g=5e3,e_=Math.ceil(fs/(gg*rr))+2,t_=14,n_=(e,t,n)=>n.set(e[t],e[t+2],-e[t+1]);async function r_({record:e,params:t,W:n,H:r,canvas:i,renderer:a,scene:o,camera:s,say:c}){document.body.classList.add(`simulator`),c(`初始化三體模擬器…`);let l=tc({renderer:a,canvas:i,W:n,H:r,rSun:nr,fps:30}),u={meta:{samples:e_,t0:0,dt:gg*rr},data:new Float32Array(e_*12)},d={uT:{value:0},uFull:{value:0},uStart:{value:0},uPixel:l.trail.uPixel},f=[0,1,2].map(()=>function(e,t){let n={uColor:{value:new H(...e)},uGain:{value:1},uTime:{value:0}},r=new B,i={value:t*7},a=new M(new _(t,48,32),new S({uniforms:n,vertexShader:`varying vec3 vN, vV, vP; void main() { vP = normalize(position); vec4 v = modelViewMatrix * vec4(position, 1.0); vN = normalMatrix * normal; vV = -v.xyz; gl_Position = projectionMatrix * v; }`,fragmentShader:`uniform vec3 uColor; uniform float uGain, uTime; varying vec3 vN, vV, vP;
      void main() { float mu = max(dot(normalize(vN), normalize(vV)), 0.0); vec3 q = vP * 9.0; float n = 0.0, a = 0.5;
        for (int i = 0; i < 4; i++) { q += sin(q.yzx * 1.3 + uTime * 0.25); n += a * sin(q.x) * sin(q.y) * sin(q.z); q *= 1.9; a *= 0.6; }
        gl_FragColor = vec4(mix(uColor * uColor, uColor, mu) * (0.45 + 0.55 * mu) * (1.0 + 0.45 * n) * uGain * 2.2, 1.0); }`}));r.add(a);let o=new M(new at(2,2),new S({uniforms:{...n,uR:i},transparent:!0,depthWrite:!1,blending:2,vertexShader:`uniform float uR; varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0) + vec4(position.xy * uR, 0.0, 0.0)); }`,fragmentShader:`uniform vec3 uColor; uniform float uGain; varying vec2 vP; void main() { float r = length(vP), e = max(1.0 - r, 0.0); gl_FragColor = vec4(uColor * uGain * e * e * 0.05 / (r * r + 0.03), 1.0); }`}));return o.frustumCulled=!1,r.add(o),r.userData.gain=n.uGain,r.userData.time=n.uTime,r.userData.color=n.uColor,r.userData.setScale=e=>{a.scale.setScalar(e),i.value=t*7*e},r}([1,1,1],nr*ls)),p=function(e){let t=new B,n={uDir:{value:[0,1,2].map(()=>new J)},uLit:{value:e.map(()=>new J)}};t.add(new M(new _(us,40,24),new S({uniforms:n,vertexShader:`varying vec3 vN; void main() { vN = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,fragmentShader:`uniform vec3 uDir[3]; uniform vec3 uLit[3]; varying vec3 vN; void main() { vec3 n = normalize(vN), c = vec3(0.05, 0.08, 0.09);
      for (int i = 0; i < 3; i++) c += uLit[i] * max(dot(n, uDir[i]), 0.0); gl_FragColor = vec4(c * vec3(0.75, 0.6, 0.45), 1.0); }`})));let r=new B,i=(e,t)=>new fe({color:e,opacity:t,transparent:!0,side:2,depthWrite:!1}),a=new M(new et(.045,48),i(4177823,.12)),o=new M(new st(.0435,.045,64),i(7339992,.9)),s=new M(new ie(9e-4,9e-4,.05,8),i(0x9fffe6,1)),c=new M(new de(.0035,.01,12),i(0x9fffe6,1));for(let e of[a,o])e.rotation.x=-Math.PI/2,e.position.y=us;return s.position.y=.04,c.position.y=.07,r.add(a,o,s,c),t.add(r),t.userData={u:n,obs:r},t}([0,1,2]);p.userData.obs.visible=!1;let m=[...f,p],g=m.map((e,t)=>function(e,t,n,r){let i=e.meta.samples,a=new Uint32Array((i-1)*6);for(let e=0;e<i-1;e++)a.set([2*e,2*e+1,2*e+2,2*e+1,2*e+3,2*e+2],e*6);let o=new lt;o.setAttribute(`position`,new z(new Float32Array(i*6),3)),o.setAttribute(`tangent3`,new z(new Float32Array(i*6),3)),o.setAttribute(`info`,new z(new Float32Array(i*4),2)),o.setIndex(new z(a,1)),ec(o,e,t);let s=new S({uniforms:{...r,uColor:{value:new H(...n)}},transparent:!0,depthWrite:!1,side:2,blending:2,vertexShader:`attribute vec3 tangent3; attribute vec2 info; uniform float uPixel; varying float vT, vS;
      void main() { vec4 v = modelViewMatrix * vec4(position, 1.0); vec3 side = cross(normalize((modelViewMatrix * vec4(tangent3, 0.0)).xyz), normalize(v.xyz));
        v.xyz += side / max(length(side), 0.15) * info.y * uPixel * max(-v.z, 0.0); vT = info.x; vS = info.y; gl_Position = projectionMatrix * v; }`,fragmentShader:`uniform vec3 uColor; uniform float uT, uFull, uStart; varying float vT, vS;
      void main() { float age = uT - vT, tail = age < 0.0 ? 0.0 : pow(max(1.0 - age / ${fs.toFixed(2)}, 0.0), 1.6);
        float a = max(tail * 0.8, vT >= uStart ? uFull * 0.13 : 0.0); if (a < 0.002) discard;
        gl_FragColor = vec4(uColor * a * smoothstep(1.0, 0.4, abs(vS)), 1.0); }`}),c=new M(o,s);return c.frustumCulled=!1,c}(u,t,t<3?[1,1,1]:ds,d)),v=new pt(new lt().setFromPoints([...Array(128)].map((e,t)=>new J(Math.cos(t*Math.PI/64),Math.sin(t*Math.PI/64),0))),new nn({color:5929616,transparent:!0,opacity:.35,depthWrite:!1})),y=new B;y.add(...m,...g,v);let ee=gr.map((e,t)=>function(e,t,n,r){let i=document.createElement(`canvas`),a=i.getContext(`2d`),o=`500 28px "PingFang TC", "Noto Sans TC", system-ui, sans-serif`;a.font=o,i.width=Math.ceil(a.measureText(e).width)+16,i.height=42,a.font=o,a.textBaseline=`middle`,a.shadowColor=`#000`,a.shadowBlur=6,a.fillStyle=t,a.fillText(e,8,i.height/2);let s=new me(i);s.colorSpace=E,s.minFilter=rt;let c=new h(new te({map:s,transparent:!0,depthTest:!1,toneMapped:!1}));return c.center.set(...r),c.userData.size=[i.width/2,i.height/2],c}(e,t<3?`#f3ece0`:`#a5f5dc`,14,t<3?[-.25,-.35]:[1.35,1.1])),x=new J,C=new dg,w=new ea,ne={sunDir:[new J,new J,new J],ang:[0,0,0],flux:[0,0,0],energy:[0,0,0],t:0,temp:0,ev:0,night:0,dark:0,camPos:new J,camQuat:new b,lens:14,frame:1},re=new it,T=document.querySelector(`#speed`),D=null,O=null,A=null,U=null,ae=null,oe=0,V=0,N=!0,P=!1,se=1,ce=`space`,F=!0,I=null,le=null,ue=null,L=null,pe=e=>{for(let t=0;t<4;t++)u.data.set([O.x[t*3],O.x[t*3+2],-O.x[t*3+1]],(e*4+t)*3)};function R(){u.meta.t0=(Math.floor(O.steps/(gg*O.sub))-e_+1)*gg*rr,d.uT.value=O.t,g.forEach((e,t)=>{ec(e.geometry,u,t),e.geometry.setDrawRange((e_-se)*6,Math.max(se-1,0)*6)})}function he(){let{x:e}=O;m.forEach((t,n)=>n_(e,n*3,t.position)),n_(O.centerOfMass(),0,x),v.position.copy(x),v.quaternion.copy(l.camera.quaternion),v.visible=O.p.contain,v.scale.setScalar(O.p.containR);let t=p.userData.u;f.forEach((e,n)=>{let r=A.gain[n]/O.sunDistance(n)**2;e.userData.gain.value=q.clamp(1.25*r**.2,.7,2.2),e.userData.time.value=O.t*6,t.uDir.value[n].copy(e.position).sub(p.position).normalize(),t.uLit.value[n].set(...e.userData.rgb).multiplyScalar(1.6*Math.min(r,30)**.6)}),p.visible=O.crashed<0}function ge({init:e,params:t,observer:n=$,preset:r=null},{autoRun:i=!0}={}){D={init:{mass:[...e.mass],temp:[...e.temp],pos:e.pos.map(e=>[...e]),vel:e.vel.map(e=>[...e])},params:{...t},observer:{...$,...n},preset:r},O=new sr(D.init,D.params),oe=0,V=0,P=!1,N=i,A={gain:D.init.mass.map((e,t)=>dr(e,D.init.temp[t])*lh.fluxUnit),radius:D.init.mass.map(ur),color:D.init.temp.map(fr)},ae={...lh,observer:dh(D.observer)},U=new gi(ae),U.reset(A,O.x,O.v,0,null),w.yaw=null,F=!0,I&&I.setSunColors(A.color),f.forEach((e,t)=>{let n=e.userData.rgb=A.color[t];e.userData.color.value.setRGB(...n,tn),e.userData.setScale(A.radius[t]/nr),g[t].material.uniforms.uColor.value.setRGB(...n,tn)});let a=[0,1,2].reduce((e,t)=>e+A.gain[t]/O.sunDistance(t)**2,0);C.reset(a),C.step({sim:O,stars:A,h:0}),he();for(let e=0;e<e_;e++)pe(e);se=1,R(),L?.populate(D)}function _e(e,t=1/0){let n=!1,r=t<1/0?1/0:_g;oe+=Math.min(e,1e9);let i=gg*rr;for(let e=Math.round(t/rr);oe>0&&e>0&&r>=O.sub;e--,r-=O.sub){for(let e=0;e<O.sub;e++)O.step();if(!O.x.every(Number.isFinite)){P=!0,N=!1;return}oe-=O.crashed<0?U.step(O.x,O.v,O.t,rr):ae.observer.omega*rr,O.steps%(gg*O.sub)||(u.data.copyWithin(0,12),pe(e_-1),se=Math.min(se+1,e_),n=!0,C.step({sim:O,stars:A,h:i}))}oe=Math.min(oe,0),n&&R(),d.uT.value=O.t}function tt(e){if(N&&!P){let t=+(T?.value||1),n=Math.min(e,.1)*t;V+=n,_e(n*ai)}P||he()}let nt={group:y,bodies:m,labels:ee,center:x,update:tt};l.setSource(nt);async function k(){return I||(le||=(async()=>{L?.setLoading(!0,.02,`讀取地表設定…`);let n=await ch({dir:hg,meta:await sh(hg),record:e,params:t,W:innerWidth,H:innerHeight,canvas:i,renderer:a,scene:o,camera:s,onProgress:(e,t)=>L?.setLoading(!0,e,t)});return n.setSunColors(A.color),I=n,ue?.setPlayer(n.player),L?.setLoading(!1),n})().catch(e=>{throw le=null,L?.setLoading(!1),L?.showToast(`地表載入失敗：${e.message}`),e}))}let j=e=>{ce=e,l.setActive(e===`space`),F=e===`ground`};L=mg({onSelectPreset:e=>{ge({...mh(e),preset:e},{autoRun:!0}),l.resetView()},onPreviewEdit:e=>{let t=hh(e);L.showErrors(t.errors)},onApply:e=>{let t=hh(e);L.showErrors(t.errors),t.errors.length||(ge({init:t.init,params:t.params,observer:t.observer,preset:null},{autoRun:!0}),L.showToast(`已套用新初值`))},onToggleRun:()=>{P||(N=!N)},onReset:()=>ge(D,{autoRun:!0}),onResetView:()=>l.resetView(),onImportConfig:e=>{ge({init:e.init,params:e.params,observer:e.observer,preset:e.preset},{autoRun:!0}),l.resetView()},getConfig:()=>D});let ot=!1,ct=location.hash.match(/cfg=([A-Za-z0-9_-]+)/);if(ct){let e=function(e){try{let t=e.replace(/-/g,`+`).replace(/_/g,`/`),n=t+`=`.repeat((4-t.length%4)%4),r=atob(n),i=Uint8Array.from(r,e=>e.charCodeAt(0));return eg(JSON.parse(new TextDecoder().decode(i)))}catch{return{errors:[{key:`hash`,msg:`分享連結已損毀或格式不符`}]}}}(ct[1]);e.errors.length?L.showToast(e.errors[0].msg):(ge({init:e.init,params:e.params,observer:e.observer,preset:e.preset},{autoRun:!0}),ot=!0)}if(!ot){let e=mh(t.get(`preset`)||`chaotic_era`);ge({...e,preset:e.id},{autoRun:!0})}t.get(`view`)===`ground`?(await k(),j(`ground`)):j(`space`);let W=0;return{title:`三體模擬器`,frames:1e3,fps:30,update:function(e,t,n=0){ce===`space`?l.update(e,n):I&&(tt(n),O.crashed<0&&!P&&U.settle(O.x,O.v,O.t,oe),U.fill(ne),w.update(U,N&&!P?n:0,F),t?(s.position.set(0,1.6,0),s.quaternion.setFromEuler(re.set(w.pitch,-w.yaw,0,`YXZ`)),I.setLens(t_)):I.setFreeLens(),I.applyState(ne,V*30,I.shouldEnv(F)),F=!1,I.composer.render()),((W+=n)>=.08||n===0)&&(W=0,L.updateDashboard(C.summary(),N,P))},get player(){return I?.player??null},get composer(){return ce===`ground`&&I?I.composer:l.composer},onResize:()=>{l.resize(innerWidth,innerHeight),I?.onResize(innerWidth,innerHeight)},hud:function(){let e=C.latest,t=document.querySelector(`#era`);if(t&&t.style.setProperty(`--era-color`,ug[e.eraKind]?.color??`#e9a45a`),P)return{era:`數值發散，請重跑或調整初值`,clock:`t = ${O.t.toFixed(2)}`};let n=ce===`ground`&&O.crashed<0&&!O.ejected()&&e.eraKind!==`triple`?function(e,t){return e.t<t?`恆紀元`:e.ang.some((t,n)=>t>na&&Math.asin(e.sunDir[n].y)+t>0)?`亂紀元・巨日`:e.temp<-1?e.ang.every(e=>e<ra)?`亂紀元・飛星，嚴寒`:`亂紀元・嚴寒`:e.temp>.35?`亂紀元・酷熱`:`亂紀元`}({t:e.stable?-1:1,ang:U.ang,temp:U.temp,sunDir:U.sun.map(([,e])=>({y:e}))},0):e.eraLabel,r=N?``:`・已暫停`,i=O.crashed>=0?``:`地表 ${Math.round(e.tempC)} °C　照度 ${e.flux.toFixed(2)}×`;return{era:n,clock:`模擬時間 t = ${O.t.toFixed(2)}${r}`,readout:i}},view:{get:()=>ce,set:j,prepare:async e=>{e===`ground`&&await k()}},hold:()=>!0,autoCamera:()=>`對準太陽 (C)`,onShell:e=>{ue=e,l.bindUI(),I&&e.setPlayer(I.player),addEventListener(`keydown`,e=>{e.repeat||e.target.matches?.(`input:not([type=range]), textarea, select`)||(e.code===`KeyP`?P||(N=!N):e.code===`KeyR`&&ce===`space`&&l.resetView())})},debug:{get sim(){return O},get config(){return D},get ground(){return I},get view(){return ce},get running(){return N},stage:l,telemetry:C,advance:e=>{_e(1/0,e),he(),L.updateDashboard(C.summary(),N,P)},selectPreset:e=>{let t=mh(e);ge({...t,preset:t.id},{autoRun:!0})},ensureGround:k}}}export{r_ as default};