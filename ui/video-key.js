import { batch } from './render-batch.js';

// Keep at most two GPU targets, not one per recording. A larger input
// always uses the first target to bound additional memory to Full HD.
const filters = [];
export function pruneKeys(now=performance.now()) {
  for (const [i,filter] of filters.entries()) {
    if (filter && now-filter.last>7000) {
      filter.gl.getExtension('WEBGL_lose_context')?.loseContext();
      filters[i]=undefined;
    }
  }
}

function createFilter() {
  const canvas = document.createElement('canvas');
  // A full-screen quad has no visible geometry edges or depth ordering.
  const gl = canvas.getContext('webgl', {
    alpha:true, premultipliedAlpha:false, preserveDrawingBuffer:true,
    antialias:false, depth:false, stencil:false,
  });
  if (!gl) return null;
  function shader(type, code) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    return shader;
  }
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, `attribute vec2 point; varying vec2 uv;
    void main(){ gl_Position=vec4(point,0.,1.); uv=point*.5+.5; }`));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `precision mediump float;
    uniform sampler2D frame; uniform vec3 key; uniform vec3 settings; varying vec2 uv;
    float light(vec3 color){ return dot(color,vec3(.299,.587,.114)); }
    vec2 chroma(vec3 color){ return vec2(color.r,color.b)-light(color); }
    void main(){
      vec4 pixel=texture2D(frame,uv);
      float difference=distance(chroma(pixel.rgb),chroma(key));
      float alpha=smoothstep(settings.x,settings.x+settings.y,difference);
      float spill=(1.-smoothstep(settings.x,settings.x+settings.y+.18,difference))*settings.z;
      gl_FragColor=vec4(mix(pixel.rgb,vec3(light(pixel.rgb)),spill),pixel.a*alpha);
    }`));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  const point = gl.getAttribLocation(program, 'point');
  gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(point);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  return { canvas, gl, key: gl.getUniformLocation(program, 'key'), settings: gl.getUniformLocation(program, 'settings') };
}

export function applyColorKey(node, source) {
  try {
    const width = node.displayWidth || node.videoWidth || node.naturalWidth || node.width;
    const height = node.displayHeight || node.videoHeight || node.naturalHeight || node.height;
    const rgb = /^#[0-9a-f]{6}$/i.test(source.keyColor) ? source.keyColor : '#00ff00';
    const tolerance=source.keyTolerance ?? .15, smooth=source.keySmoothness ?? .10, spill=source.keySpill ?? .55;
    const cache=batch?.keys;
    // Text and colour can be repainted in-place for a studio edit.
    const reusable=cache && source.type!=='text' && source.type!=='color';
    if (reusable) {
      const hit=cache.findIndex(entry=>entry && entry.node===node && entry.id===source.id &&
        entry.width===width && entry.height===height && entry.rgb===rgb && entry.tolerance===tolerance &&
        entry.smooth===smooth && entry.spill===spill);
      if (hit>=0 && filters[hit] && !filters[hit].gl.isContextLost()) return filters[hit].canvas;
    }
    let slot=cache?.[0] && width*height<=1920*1080 ? 1 : 0;
    if (filters[slot]===undefined) {
      try { filters[slot]=createFilter(); } catch { filters[slot]=null; }
    }
    if (!filters[slot] && slot===1) slot=0;
    if (cache) cache[slot]=null;
    const filter=filters[slot];
    if (!filter) return node;
    const {canvas,gl,key,settings}=filter;
    if (gl.isContextLost()) { filters[slot]=undefined; return node; }
    filter.last=performance.now();
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const [r, g, b] = rgb.slice(1).match(/../g).map(byte => parseInt(byte, 16) / 255);
    gl.viewport(0, 0, width, height);
    gl.uniform3f(key, r, g, b);
    gl.uniform3f(settings,tolerance,smooth,spill);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, node);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (reusable) cache[slot]={node,id:source.id,width,height,rgb,tolerance,smooth,spill};
    return canvas;
  } catch { return node; }
}
