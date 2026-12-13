let filter;

function createFilter() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true });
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
    if (filter === undefined) filter = createFilter();
    if (!filter) return node;
    const { canvas, gl, key, settings } = filter;
    if (gl.isContextLost()) return node;
    const width = node.videoWidth || node.naturalWidth || node.width;
    const height = node.videoHeight || node.naturalHeight || node.height;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const rgb = /^#[0-9a-f]{6}$/i.test(source.keyColor) ? source.keyColor : '#00ff00';
    const [r, g, b] = rgb.slice(1).match(/../g).map(byte => parseInt(byte, 16) / 255);
    gl.viewport(0, 0, width, height);
    gl.uniform3f(key, r, g, b);
    gl.uniform3f(settings, source.keyTolerance ?? .15, source.keySmoothness ?? .10, source.keySpill ?? .55);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, node);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return canvas;
  } catch { return node; }
}
