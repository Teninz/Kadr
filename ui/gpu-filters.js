// SDR fast path for known built-in filters. Only use a complete compatible
// chain. Third-party DLLs and unsupported property sets stay in libobs.
const keyColors={green:0x00ff00,blue:0xff0000,red:0x0000ff,magenta:0xff00ff,custom:0};
const keyRanges={gamma:[-1,1,0],contrast:[-4,4,0],brightness:[-1,1,0],opacity:[0,1,1],
  key_color:[0,4294967295,65280]};
const ranges = {
  color_key_filter_v2:{...keyRanges,similarity:[1,1000,80],smoothness:[1,1000,50]},
  chroma_key_filter_v2:{...keyRanges,similarity:[1,1000,400],smoothness:[1,1000,80],spill:[1,1000,100]},
  luma_key_filter_v2:{luma_min:[0,1,0],luma_max:[0,1,1],luma_min_smooth:[0,1,0],luma_max_smooth:[0,1,0]},
  color_filter_v2: {gamma:[-3,3,0],contrast:[-4,4,0],brightness:[-1,1,0],saturation:[-1,5,0],
    hue_shift:[-180,180,0],opacity:[0,1,1],color_multiply:[0,4294967295,16777215],color_add:[0,4294967295,0]},
  sharpness_filter_v2:{sharpness:[0,1,.08]},
};

export function gpuPlan(chain) {
  if (!chain.length || chain.length>8) return null;
  const steps=[];
  for(const entry of chain) {
    if(entry.plugin!=='obs-filters' || !Object.hasOwn(ranges,entry.id)) return null;
    const defaults=ranges[entry.id];
    let params;
    try { params=JSON.parse(entry.settings ?? '{}'); } catch {return null;}
    if (!params || typeof params!=='object' || Array.isArray(params)) return null;
    if (defaults.key_color) {
      const type=params.key_color_type ?? 'green';
      if (typeof type!=='string' || !Object.hasOwn(keyColors,type)) return null;
      if (type!=='custom') params.key_color=keyColors[type];
      // The blue chroma-screen preset differs from the plain blue color key.
      if (type==='blue' && entry.id==='chroma_key_filter_v2') params.key_color=0xff9900;
      delete params.key_color_type;
    }
    if (Object.keys(params).some(k=>!Object.hasOwn(defaults,k))) return null;
    for(const [key,[min,max,value]] of Object.entries(defaults)) {
      if (!Object.hasOwn(params,key)) params[key]=value;
      else if (!Number.isFinite(params[key]) || params[key]<min || params[key]>max) return null;
    }
    steps.push({id:entry.id,params});
  }
  return steps;
}

const vertex = `#version 300 es
out vec2 uv;
void main(){
  uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(uv*2.0-1.0,0.,1.);
}`;
const fragment = `#version 300 es
precision highp float;
uniform sampler2D frame;
uniform vec2 pixel;
uniform vec4 grade;
uniform vec4 tone;
uniform vec3 tint, lift;
uniform float edge;
uniform int mode;
uniform vec3 key;
uniform vec4 mask;
uniform bool lastPass, firstPass;
in vec2 uv;
out vec4 result;
vec3 encode(vec3 x) {
  x=clamp(x,0.,1.);
  return mix(x*12.92,1.055*pow(x,vec3(1./2.4))-.055,greaterThan(x,vec3(.0031308)));
}
vec4 correct(vec4 sampleColor) {
  float a=sampleColor.a;
  vec3 c=pow(sampleColor.rgb/max(a,1.e-6),vec3(grade.x))*grade.y+grade.z*a;
  c=mix(vec3(dot(c,vec3(.299,.587,.114))),c,grade.w);
  c=tone.x*c+tone.y*c.yzx+tone.z*c.zxy;
  a*=tone.w;
  return vec4((c*tint+lift*a)*a,a);
}
vec4 readPixel(vec2 position) {
  vec4 v=texture(frame,position);
  if (firstPass) v.rgb=mix(v.rgb/12.92,pow((v.rgb+.055)/1.055,vec3(2.4)),greaterThan(v.rgb,vec3(.04045)));
  return v;
}
vec4 neighbor(float dx,float dy){return readPixel(uv+vec2(dx,dy)*pixel);}
vec4 sharpen(vec4 c) {
  vec4 l=neighbor(-1.,0.),r=neighbor(1.,0.),u=neighbor(0.,1.),d=neighbor(0.,-1.);
  if ((l==c || r==c) && (u==c || d==c)) return c;
  vec4 around=l+r+u+d+neighbor(-1.,-1.)+neighbor(-1.,1.)+neighbor(1.,-1.)+neighbor(1.,1.);
  return clamp(c+edge*(8.*c-around),0.,1.);
}
vec2 chroma(vec3 rgb) {
  return vec2(dot(rgb,vec3(-.100644,-.338572,.439216)),dot(rgb,vec3(.439216,-.398942,-.040274)));
}
float delta(vec3 c) { return distance(chroma(encode(c)),chroma(key)); }
float soft(float x,float softness) {
  return softness<=0. ? (x>0. ? 1. : 0.) : smoothstep(0.,softness,x);
}
vec4 keyed(vec4 v) {
  vec3 rgb=v.rgb/max(v.a,1.e-6);
  float luma=dot(rgb,vec3(.2126,.7152,.0722));
  float alpha=v.a;
  if(mode==2) {
    alpha*=soft(luma-mask.x,mask.z)*(1.-soft(luma-mask.y+mask.w,mask.w));
  } else {
    if(mode==3) {
      alpha*=clamp((distance(encode(rgb),key)-mask.x)/mask.y,0.,1.);
    } else {
      float d=delta(rgb);
      for(int i=0;i<4;i++) {
        vec2 axis=i<2 ? vec2(1.,0.) : vec2(0.,1.);
        axis*=i%2==0 ? 1. : -1.;
        vec2 diagonal=axis+vec2(axis.y,-axis.x);
        d+=2.*delta((neighbor(axis.x,axis.y).rgb+neighbor(diagonal.x,diagonal.y).rgb)*.5);
      }
      vec2 k=pow(clamp((d/9.-mask.x)/mask.yz,0.,1.),vec2(1.5));
      alpha*=k.x;
      rgb=mix(vec3(luma),rgb,k.y);
    }
    alpha*=grade.w;
    rgb=pow(rgb,vec3(grade.x))*grade.y+grade.z;
  }
  return vec4(rgb*alpha,alpha);
}
void main() {
  vec4 c=readPixel(uv);
  vec4 v=mode==0 ? correct(c) : mode==1 ? sharpen(c) : keyed(c);
  result=lastPass ? vec4(encode(v.rgb),v.a) : v;
}`;

const linear = value => value<=.04045 ? value/12.92 : ((value+.055)/1.055)**2.4;
const color = value => [0,8,16].map(shift=>linear(((value>>>shift)&255)/255));
const adjust = v => v<0 ? 1/(1-v) : 1+v;
let contexts=0;
export function createGpuFilters(steps,w,h) {
  if (!steps || contexts>=4) return null;
  const canvas=Object.assign(document.createElement('canvas'),{width:w,height:h});
  const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:false,stencil:false,
    preserveDrawingBuffer:true,premultipliedAlpha:false,failIfMajorPerformanceCaveat:true});
  if (!gl) return null;
  contexts++;
  let closed=false;
  function dispose() {
    if (closed) return;
    closed=true;
    contexts--;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  try {
    const program=gl.createProgram();
    function attach(type,code) {
      const shader=gl.createShader(type);
      gl.shaderSource(shader,code);
      gl.compileShader(shader);
      gl.attachShader(program,shader);
      gl.deleteShader(shader);
    }
    attach(gl.VERTEX_SHADER,vertex);
    attach(gl.FRAGMENT_SHADER,fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.disable(gl.DITHER);
    const loc=name=>gl.getUniformLocation(program,name);
    const edge=loc('edge'),grade=loc('grade'),tone=loc('tone'),tint=loc('tint'),lift=loc('lift'),last=loc('lastPass'),first=loc('firstPass');
    gl.uniform2f(loc('pixel'),1/w,1/h);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    const mode=loc('mode'),key=loc('key'),mask=loc('mask');
    const passes=steps.map(({params:p})=>{
      if (p.sharpness!==undefined) return ()=>{
        gl.uniform1i(mode,1);
        gl.uniform1f(edge,p.sharpness);
      };
      if (p.luma_min!==undefined) return ()=>{
        gl.uniform1i(mode,2);
        gl.uniform4f(mask,p.luma_min,p.luma_max,p.luma_min_smooth,p.luma_max_smooth);
      };
      if (p.key_color!==undefined) {
        const rgb=[0,8,16].map(shift=>((p.key_color>>>shift)&255)/255);
        return ()=>{
          gl.uniform1i(mode,p.spill ? 4 : 3);
          gl.uniform3fv(key,rgb);
          gl.uniform4f(mask,p.similarity/1000,p.smoothness/1000,(p.spill ?? 1)/1000,0);
          gl.uniform4f(grade,adjust(-p.gamma),adjust(p.contrast),p.brightness,p.opacity);
        };
      }
      const angle=p.hue_shift*Math.PI/180;
      const cos=Math.cos(angle),sin=Math.sin(angle)/Math.sqrt(3),base=(1-cos)/3;
      const mult=color(p.color_multiply),add=color(p.color_add);
      return ()=>{
        gl.uniform1i(mode,0);
        gl.uniform4f(grade,adjust(-p.gamma),adjust(p.contrast),p.brightness,1+p.saturation);
        gl.uniform4f(tone,cos+base,base+sin,base-sin,p.opacity);
        gl.uniform3fv(tint,mult);
        gl.uniform3fv(lift,add);
      };
    });
    function texture(format=gl.SRGB8_ALPHA8) {
      const t=gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D,t);
      for(const k of [gl.TEXTURE_MAG_FILTER,gl.TEXTURE_MIN_FILTER]) gl.texParameteri(gl.TEXTURE_2D,k,gl.NEAREST);
      for(const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D,k,gl.CLAMP_TO_EDGE);
      gl.texStorage2D(gl.TEXTURE_2D,1,format,w,h);
      return t;
    }
    const input=texture(gl.RGBA8);
    const targets=Array.from({length:Math.min(steps.length-1,2)},()=>{
      const tex=texture(),fbo=gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error('GPU target unavailable');
      return {tex,fbo};
    });
    let verified=false;
    return {canvas,dispose,lost:()=>gl.isContextLost(),draw(node){
      if (closed || gl.isContextLost()) return false;
      gl.bindTexture(gl.TEXTURE_2D,input);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,node);
      for(let i=0;i<passes.length;i++) {
        const end=i===passes.length-1;
        const target=end ? null : targets[i%2];
        gl.bindFramebuffer(gl.FRAMEBUFFER,target?.fbo ?? null);
        gl.uniform1i(last,end);
        gl.uniform1i(first,i===0);
        passes[i]();
        gl.drawArrays(gl.TRIANGLES,0,3);
        if (!end) gl.bindTexture(gl.TEXTURE_2D,target.tex);
      }
      if (!verified) verified=gl.getError()===gl.NO_ERROR;
      return verified;
    }};
  } catch {
    dispose();
    return null;
  }
}
