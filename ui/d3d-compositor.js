// The desktop runtime owns the D3D11 device via ANGLE. Verify the backend
// before allocating video surfaces. Never force a different driver globally.
import { batch } from './render-batch.js';

const audio = new Set(['microphone','application','system']);
const supported = new Set(['display','game','media','image','camera','color']);
const hex = /^#[0-9a-f]{6}$/i;
const rgb = value => [1,3,5].map(i=>parseInt(value.slice(i,i+2),16)/255);

export const hardwareD3D11 = name => typeof name === 'string' &&
  /ANGLE.*\b(?:Direct3D11|D3D11)\b/i.test(name) && !/swiftshader|basic render|warp|software/i.test(name);

export function layerGeometry(source, width, height, inputWidth, inputHeight) {
  const {left=0,right=0,top=0,bottom=0}=source.crop ?? {};
  const cw=1-left-right, ch=1-top-bottom;
  const {x,y,w,h,flipX,flipY}=source;
  const solid=source.type==='color';
  const scale=Math.min(w*width/(cw*inputWidth),h*height/(ch*inputHeight));
  const dw=solid ? cw*w : source.stretch ? w : scale*cw*inputWidth/width;
  const dh=solid ? ch*h : source.stretch ? h : scale*ch*inputHeight/height;
  return {
    box:[solid ? x+w*(flipX?right:left) : x+(w-dw)/2,solid ? y+h*(flipY?bottom:top) : y+(h-dh)/2,dw,dh],
    uv:[flipX?1-right:left,flipY?1-bottom:top,flipX?-cw:cw,flipY?-ch:ch],
  };
}

export function videoLayers(sources,resources,width,height) {
  const layers=[];
  let pixels=0;
  for(let i=sources.length-1;i>=0;i--){
    const s=sources[i];
    if(!s.visible || audio.has(s.type))continue;
    // Decline the entire frame if even one visible layer cannot be matched.
    if(!supported.has(s.type) || s.rotation || s.blur || s.hue || s.grayscale || s.sepia || s.invert ||
      (s.brightness??1)!==1 || (s.contrast??1)!==1 || (s.saturation??1)!==1 ||
      s.obsVideo?.some(f=>f.enabled) || layers.length>=16)return null;
    const solid=s.type==='color';
    if(solid && !hex.test(s.color))return null;
    const node=solid ? null : resources.get(s.id)?.element;
    const w=solid ? 1 : node?.displayWidth || node?.videoWidth || node?.naturalWidth || node?.width;
    const h=solid ? 1 : node?.displayHeight || node?.videoHeight || node?.naturalHeight || node?.height;
    if(!w || !h || node?.readyState<2 || node?.complete===false)return null;
    if(!solid)pixels+=w*h;
    if(pixels>2*3840*2160)return null;
    const geometry=layerGeometry(s,width,height,w,h);
    layers.push({s,node,...geometry});
  }
  return pixels ? layers : null;
}

const vertex = `#version 300 es
uniform vec4 box, region;
out vec2 uv;
void main(){
  vec2 p=vec2(gl_VertexID & 1,gl_VertexID >> 1);
  uv=region.xy+region.zw*p;
  gl_Position=vec4((box.xy+box.zw*p)*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform sampler2D frame;
uniform vec4 tint;
uniform bool solid;
uniform vec3 key, mask;
float light(vec3 c){return dot(c,vec3(.299,.587,.114));}
vec2 chroma(vec3 c){return c.rb-light(c);}
void main(){
  vec4 c=solid ? vec4(tint.rgb,1.) : texture(frame,uv);
  if(mask.y>0.){
    float d=distance(chroma(c.rgb),chroma(key));
    float spill=(1.-smoothstep(mask.x,mask.x+mask.y+.18,d))*mask.z;
    c=vec4(mix(c.rgb,vec3(light(c.rgb)),spill),c.a*smoothstep(mask.x,mask.x+mask.y,d));
  }
  result=vec4(c.rgb,c.a*tint.a);
}`;

function device(width,height) {
  const canvas=new OffscreenCanvas(width,height);
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false,
    preserveDrawingBuffer:false,failIfMajorPerformanceCaveat:true});
  if(!gl)return null;
  const dispose=()=>gl.getExtension('WEBGL_lose_context')?.loseContext();
  try {
    const ext=gl.getExtension('WEBGL_debug_renderer_info');
    if(!ext || !hardwareD3D11(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) ||
        gl.drawingBufferWidth!==width || gl.drawingBufferHeight!==height){dispose();return null;}
    const program=gl.createProgram();
    for(const [kind,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
      const shader=gl.createShader(kind);
      gl.shaderSource(shader,source);
      gl.compileShader(shader);
      gl.attachShader(program,shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const u=Object.fromEntries(['box','region','solid','mask','tint','key'].map(k=>[k,gl.getUniformLocation(program,k)]));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    const textures=[];
    function bind(index) {
      if(textures[index])return gl.bindTexture(gl.TEXTURE_2D,textures[index]);
      const texture=gl.createTexture();
      textures[index]=texture;
      gl.bindTexture(gl.TEXTURE_2D,texture);
      for(const field of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,field,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    }
    bind(0);
    function paint(layers,background){
      gl.clearColor(...rgb(background),1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Reuse a texture only for the same DOM source in this synchronous
      // render batch. The next tick may have a new frame on the same node.
      const inputs=batch ? (batch.inputs ??= new Map()) : new Map();
      if(!inputs.has(gl))inputs.set(gl,{slots:new Map(),pixels:0});
      const state=inputs.get(gl);
      const slots=state.slots;
      bind(0);
      for(const {node,s,box,uv} of layers){
        const color=node ? [1,1,1] : rgb(s.color);
        if(node && slots.has(node))bind(slots.get(node));
        else if(node){
          const pixels=(node.displayWidth || node.videoWidth || node.naturalWidth || node.width)*(node.displayHeight || node.videoHeight || node.naturalHeight || node.height);
          if(state.pixels+pixels>2*3840*2160){
            // Separate canvases may reference unrelated sources. Release
            // the previous set before exceeding the shared texture budget.
            while(textures.length>1)gl.deleteTexture(textures.pop());
            slots.clear();
            state.pixels=0;
          }
          state.pixels+=pixels;
          const index=slots.size+1;
          bind(index);
          gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,batch?.live?.get(node) ?? node);
          slots.set(node,index);
        }
        gl.uniform1i(u.solid,node?0:1);
        gl.uniform4f(u.tint,...color,s.opacity??1);
        gl.uniform4fv(u.box,box);
        gl.uniform4fv(u.region,uv);
        if(node && s.key){
          gl.uniform3fv(u.key,rgb(hex.test(s.keyColor)?s.keyColor:'#00ff00'));
          gl.uniform3f(u.mask,s.keyTolerance??.15,s.keySmoothness??.10,s.keySpill??.55);
        } else gl.uniform3f(u.mask,0,0,0);
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      }
      while(textures.length>slots.size+1)gl.deleteTexture(textures.pop());
      if(gl.isContextLost() || gl.getError()!==gl.NO_ERROR)throw Error('D3D11');
      return canvas;
    }
    return {paint,dispose};
  } catch(error) { dispose();throw error; }
}

// Consume the surface immediately. Only immutable snapshots survive another
// draw, and only until all synchronous encoder submissions for this tick end.
export class D3DCompositor {
  #gpu;
  #width;
  #height;
  #blocked=false;
  constructor(width,height) {
    this.#width=width;
    this.#height=height;
  }
  get unavailable(){return this.#blocked;}
  close(){
    this.#gpu?.dispose();
    this.#gpu=null;
  }
  frame(scene,background,resources,timing,share) {
    if(this.#blocked || !hex.test(background))return null;
    try {
      const snapshots=share && batch ? (batch.snapshots ??= new Map()) : null;
      const previous=snapshots?.get(this);
      if(previous?.scene===scene && previous.background===background)
        return new VideoFrame(previous.frame,timing);
      const layers=videoLayers(scene.sources,resources,this.#width,this.#height);
      if(!layers)return null;
      this.#gpu ??= device(this.#width,this.#height);
      if(!this.#gpu){this.#blocked=true;return null;}
      const surface=this.#gpu.paint(layers,background);
      const frame=new VideoFrame(surface,timing);
      if(snapshots){
        previous?.frame.close();
        snapshots.set(this,{scene,background,frame});
        return new VideoFrame(frame,timing);
      }
      return frame;
    } catch {
      this.#blocked=true;
      this.close();
      return null;
    }
  }
}
