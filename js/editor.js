// GPU photo editor: looks, pro adjustments, portrait blur, straighten, frames.
const VS = `attribute vec2 p;varying vec2 uv;void main(){uv=p*.5+.5;uv.y=1.-uv.y;gl_Position=vec4(p,0,1);}`;
const FS = `precision highp float;varying vec2 uv;
uniform sampler2D img,msk;uniform vec2 tx;uniform float asp;
uniform float exposure,contrast,highlights,shadows,whites,blacks,temp,tint,sat,vib,fade,vignette,grain,sharpen,clarity,curve,bw,blur,hasMask,rot,seed,splitAmt;
uniform vec3 splitS,splitH;
float lum(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
vec3 toLin(vec3 c){return pow(c,vec3(2.2));}vec3 toSrgb(vec3 c){return pow(max(c,0.),vec3(1./2.2));}
float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233))+seed)*43758.5453);}
vec2 R(vec2 u){vec2 c=u-.5;c.x*=asp;float s=sin(rot),k=cos(rot);c=vec2(k*c.x-s*c.y,s*c.x+k*c.y);
 float sc=abs(k)+abs(s)*max(asp,1./asp);c/=sc;c.x/=asp;return c+.5;}
vec3 S(vec2 u){return texture2D(img,u).rgb;}
void main(){
 vec2 u=R(uv);
 vec3 c=S(u);
 if(sharpen>0.||clarity>0.){
  vec3 b=(S(u+vec2(tx.x,0))+S(u-vec2(tx.x,0))+S(u+vec2(0,tx.y))+S(u-vec2(0,tx.y)))*.25;
  c+= (c-b)*sharpen*1.6;
  vec3 b2=(S(u+vec2(tx.x*6.,0))+S(u-vec2(tx.x*6.,0))+S(u+vec2(0,tx.y*6.))+S(u-vec2(0,tx.y*6.)))*.25;
  float l=lum(c);c+=(c-b2)*clarity*1.2*(1.-abs(l-.5)*1.6);
 }
 if(blur>0.&&hasMask>.5){
  float m=texture2D(msk,u).r;
  vec3 acc=vec3(0);float n=0.;
  float mf=(texture2D(msk,u+vec2(.004,0)).r+texture2D(msk,u-vec2(.004,0)).r+texture2D(msk,u+vec2(0,.004)).r+texture2D(msk,u-vec2(0,.004)).r+m*4.)/8.;
  for(int i=0;i<48;i++){float a=float(i)*2.39996;float r=sqrt((float(i)+.5)/48.)*blur*.06;vec2 o=vec2(cos(a),sin(a)*asp)*r;
   vec3 sm=S(u+o);float l=lum(sm);float wgt=1.+smoothstep(.75,1.,l)*3.;  // bright spots bloom like real bokeh
   float ms=texture2D(msk,u+o).r; wgt*=1.-ms*.9;                       // don't smear the person into the background
   acc+=sm*wgt;n+=wgt;}
  c=mix(acc/max(n,.001),c,smoothstep(.3,.7,mf));
 }
 vec3 l=toLin(clamp(c,0.,1.));
 l*=exp2(exposure);
 l*=vec3(1.+temp*.18,1.+tint*.06,1.-temp*.18)*vec3(1.-tint*.04,1.,1.-tint*.04);
 c=toSrgb(l);
 float y=lum(c);
 c+=shadows*.35*(1.-smoothstep(0.,.5,y))*(1.-y);
 c+=highlights*.35*smoothstep(.45,1.,y)*y;
 c+=whites*.18*smoothstep(.7,1.,y);
 c+=blacks*.15*(1.-smoothstep(0.,.25,y));
 c=(c-.5)*(1.+contrast)+.5;
 c=mix(c,c*c*(3.-2.*c),curve);
 y=lum(c);
 vec3 tS=mix(vec3(y),splitS,.5),tH=mix(vec3(y),splitH,.5);
 c=mix(c,c+(splitS-.5)*.35,splitAmt*(1.-smoothstep(.0,.6,y)));
 c=mix(c,c+(splitH-.5)*.35,splitAmt*smoothstep(.4,1.,y));
 y=lum(c);
 float mx=max(c.r,max(c.g,c.b)),mn=min(c.r,min(c.g,c.b)),s0=mx-mn;
 c=mix(vec3(y),c,1.+sat+vib*(1.-s0)*1.2);
 c=mix(c,vec3(y),bw);
 c=mix(c,c*.86+.08,fade);
 vec2 d=uv-.5;d.x*=asp;float v=smoothstep(.85,.2,length(d)*1.1);
 c*=mix(1.,v,vignette);
 c+=(hash(floor(uv/tx))-.5)*grain*.12;
 gl_FragColor=vec4(clamp(c,0.,1.),1.);
}`;

export const DEFAULTS = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temp: 0, tint: 0, sat: 0, vib: 0, fade: 0, vignette: 0, grain: 0, sharpen: 0, clarity: 0, curve: 0, bw: 0, blur: 0, rot: 0, splitAmt: 0, splitS: [0.5, 0.5, 0.5], splitH: [0.5, 0.5, 0.5] };
export const SLIDERS = [
  ['exposure', 'Exposure', -2, 2], ['contrast', 'Contrast', -0.6, 0.6], ['highlights', 'Highlights', -1, 1], ['shadows', 'Shadows', -1, 1],
  ['whites', 'Whites', -1, 1], ['blacks', 'Blacks', -1, 1], ['temp', 'Warmth', -1, 1], ['tint', 'Tint', -1, 1],
  ['sat', 'Saturation', -1, 1], ['vib', 'Vibrance', -1, 1], ['clarity', 'Clarity', 0, 1], ['sharpen', 'Sharpen', 0, 1],
  ['fade', 'Fade', 0, 0.6], ['vignette', 'Vignette', 0, 1], ['grain', 'Grain', 0, 1], ['blur', 'Portrait blur', 0, 1], ['rot', 'Straighten', -0.26, 0.26],
];
const T = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
export const LOOKS = [
  ['Natural', {}],
  ['Auto', null],
  ['Bright room', { exposure: 0.25, shadows: 0.4, highlights: -0.35, temp: -0.05, vib: 0.15, clarity: 0.15 }],
  ['Warm film', { temp: 0.22, fade: 0.08, curve: 0.25, grain: 0.18, sat: -0.06, splitAmt: 0.35, splitS: T('#3d6b78'), splitH: T('#f0b070') }],
  ['Cool film', { temp: -0.18, fade: 0.06, curve: 0.2, grain: 0.14, splitAmt: 0.25, splitS: T('#304a70'), splitH: T('#e8e0c8') }],
  ['Golden hour', { temp: 0.38, tint: 0.06, vib: 0.25, highlights: -0.2, vignette: 0.25, curve: 0.1 }],
  ['Teal & orange', { contrast: 0.12, sat: 0.08, splitAmt: 0.55, splitS: T('#1f7c86'), splitH: T('#f39a4c') }],
  ['Matte', { fade: 0.2, contrast: -0.08, sat: -0.12, curve: 0.1 }],
  ['Vivid', { vib: 0.45, contrast: 0.18, clarity: 0.25, sharpen: 0.2 }],
  ['Pastel', { exposure: 0.2, sat: -0.25, fade: 0.14, contrast: -0.15, temp: 0.05, tint: 0.06 }],
  ['Dusk', { temp: -0.12, tint: 0.1, exposure: -0.12, fade: 0.06, splitAmt: 0.45, splitS: T('#4b3a78'), splitH: T('#f2a3a8') }],
  ['Coast', { temp: -0.08, sat: -0.1, highlights: -0.25, fade: 0.05, vib: 0.12, clarity: 0.1 }],
  ['Cinematic', { contrast: 0.2, curve: 0.2, vignette: 0.32, fade: 0.05, splitAmt: 0.3, splitS: T('#1f5d70'), splitH: T('#f0a060') }],
  ['Food pop', { vib: 0.38, exposure: 0.12, contrast: 0.14, temp: 0.08, sharpen: 0.3, clarity: 0.15 }],
  ['Night', { shadows: 0.25, temp: -0.12, contrast: 0.16, blacks: -0.12, sat: 0.1 }],
  ['Mono', { bw: 1, contrast: 0.2, grain: 0.1, curve: 0.15 }],
  ['Noir', { bw: 1, contrast: 0.45, blacks: -0.25, vignette: 0.45, grain: 0.22, curve: 0.3 }],
];
export const FRAMES = ['None', 'White border', 'Gallery mat', 'Instant', 'Film strip', 'Date stamp', 'Black edge', 'Cinema bars'];

export class Editor {
  constructor(canvas) {
    this.c = canvas;
    const gl = (this.gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, premultipliedAlpha: false }));
    if (!gl) throw new Error('WebGL unavailable');
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const p = (this.p = gl.createProgram());
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p); gl.useProgram(p);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = this._tex(0); this.mtex = this._tex(1);
    gl.uniform1i(gl.getUniformLocation(p, 'img'), 0); gl.uniform1i(gl.getUniformLocation(p, 'msk'), 1);
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.hasMask = false;
  }
  _tex(unit) {
    const gl = this.gl, t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  setImage(src) { // canvas or image
    const gl = this.gl;
    let s = src;
    const lim = Math.min(this.maxTex, 4096);
    if (src.width > lim || src.height > lim) {
      const k = lim / Math.max(src.width, src.height);
      s = document.createElement('canvas'); s.width = Math.round(src.width * k); s.height = Math.round(src.height * k);
      s.getContext('2d').drawImage(src, 0, 0, s.width, s.height);
    }
    this.src = s; this.w = s.width; this.h = s.height;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, s);
    this.hasMask = false;
  }
  setMask(m) { // {data Float32Array, w, h}
    const gl = this.gl, u8 = new Uint8Array(m.w * m.h * 4);
    for (let i = 0; i < m.w * m.h; i++) { const v = Math.round(m.data[i] * 255); u8[i * 4] = u8[i * 4 + 1] = u8[i * 4 + 2] = v; u8[i * 4 + 3] = 255; }
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.mtex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, m.w, m.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, u8);
    this.hasMask = true;
  }
  render(params, w, h) {
    const gl = this.gl, P = { ...DEFAULTS, ...params };
    this.c.width = w; this.c.height = h; gl.viewport(0, 0, w, h);
    const U = (n) => gl.getUniformLocation(this.p, n);
    for (const k of Object.keys(DEFAULTS)) { if (Array.isArray(P[k])) gl.uniform3fv(U(k), P[k]); else gl.uniform1f(U(k), P[k]); }
    gl.uniform2f(U('tx'), 1 / this.w, 1 / this.h); gl.uniform1f(U('asp'), this.w / this.h);
    gl.uniform1f(U('hasMask'), this.hasMask ? 1 : 0); gl.uniform1f(U('seed'), 1.7);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.mtex);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  // auto-adjust from histogram
  auto() {
    const s = document.createElement('canvas'); s.width = 96; s.height = Math.max(1, Math.round(96 * this.h / this.w));
    const x = s.getContext('2d'); x.drawImage(this.src, 0, 0, s.width, s.height);
    const d = x.getImageData(0, 0, s.width, s.height).data, n = d.length / 4;
    const ys = new Float32Array(n); let r = 0, b = 0;
    for (let i = 0; i < n; i++) { ys[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255; r += d[i * 4]; b += d[i * 4 + 2]; }
    const so = Float32Array.from(ys).sort();
    const p02 = so[Math.floor(n * 0.02)], p50 = so[Math.floor(n * 0.5)], p98 = so[Math.floor(n * 0.98)];
    return {
      exposure: Math.max(-1, Math.min(1.2, Math.log2(0.45 / Math.max(0.05, p50)) * 0.6)),
      contrast: Math.max(-0.2, Math.min(0.3, (0.75 - (p98 - p02)) * 0.4)),
      shadows: p02 > 0.08 ? 0 : 0.25, highlights: p98 > 0.97 ? -0.35 : 0,
      temp: Math.max(-0.3, Math.min(0.3, (b - r) / n / 255 * 1.2)), vib: 0.15,
    };
  }
  // full composite with frame → canvas
  export(params, frame = 'None', caption = '', maxSide = 4096) {
    const k = Math.min(1, maxSide / Math.max(this.w, this.h));
    const w = Math.round(this.w * k), h = Math.round(this.h * k);
    this.render(params, w, h);
    return composeFrame(this.c, frame, caption);
  }
}

export function composeFrame(src, frame, caption = '') {
  const w = src.width, h = src.height, m = Math.max(w, h);
  const out = document.createElement('canvas');
  const date = new Date(), ds = `${String(date.getFullYear()).slice(2)} ${String(date.getMonth() + 1).padStart(2, ' ')} ${String(date.getDate()).padStart(2, '0')}`;
  let x, ctx;
  const stamp = (c, X, Y, size) => { c.font = `600 ${size}px "Courier New", monospace`; c.fillStyle = '#ff8a2a'; c.shadowColor = 'rgba(255,90,0,.8)'; c.shadowBlur = size * 0.4; c.fillText(`'${ds}`, X, Y); c.shadowBlur = 0; };
  switch (frame) {
    case 'White border': { const b = Math.round(m * 0.035); out.width = w + 2 * b; out.height = h + 2 * b; ctx = out.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height); ctx.drawImage(src, b, b); break; }
    case 'Gallery mat': { const b = Math.round(m * 0.08); out.width = w + 2 * b; out.height = h + 2 * b + Math.round(b * 0.4); ctx = out.getContext('2d'); ctx.fillStyle = '#f4f1ea'; ctx.fillRect(0, 0, out.width, out.height); ctx.fillStyle = 'rgba(0,0,0,.08)'; ctx.fillRect(b - 2, b - 2, w + 4, h + 4); ctx.drawImage(src, b, b); break; }
    case 'Instant': { const b = Math.round(m * 0.05), bt = Math.round(m * 0.2); out.width = w + 2 * b; out.height = h + b + bt; ctx = out.getContext('2d'); ctx.fillStyle = '#fbfaf6'; ctx.fillRect(0, 0, out.width, out.height); ctx.drawImage(src, b, b); ctx.fillStyle = '#333'; ctx.font = `italic ${Math.round(bt * 0.22)}px Georgia, serif`; ctx.textAlign = 'center'; ctx.fillText(caption || date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }), out.width / 2, h + b + bt * 0.55); break; }
    case 'Film strip': { const b = Math.round(m * 0.075); out.width = w + 2 * b; out.height = h + Math.round(b * 0.6); ctx = out.getContext('2d'); ctx.fillStyle = '#111'; ctx.fillRect(0, 0, out.width, out.height); ctx.drawImage(src, b, Math.round(b * 0.3)); ctx.fillStyle = '#e9e3d0'; const hs = b * 0.32; for (let y = hs; y < out.height - hs; y += hs * 2.1) { ctx.fillRect(b * 0.3, y, b * 0.4, hs); ctx.fillRect(out.width - b * 0.7, y, b * 0.4, hs); } ctx.fillStyle = '#ffb347'; ctx.font = `600 ${Math.round(b * 0.18)}px monospace`; ctx.save(); ctx.translate(b * 0.85, out.height / 2); ctx.rotate(-Math.PI / 2); ctx.fillText('VANTAGE 400', 0, 0); ctx.restore(); break; }
    case 'Date stamp': { out.width = w; out.height = h; ctx = out.getContext('2d'); ctx.drawImage(src, 0, 0); stamp(ctx, w * 0.68, h * 0.94, Math.round(m * 0.032)); break; }
    case 'Black edge': { const b = Math.round(m * 0.02); out.width = w + 2 * b; out.height = h + 2 * b; ctx = out.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, out.width, out.height); ctx.drawImage(src, b, b); break; }
    case 'Cinema bars': { out.width = w; out.height = h; ctx = out.getContext('2d'); ctx.drawImage(src, 0, 0); const bar = Math.max(0, (h - w / 2.39) / 2); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, bar); ctx.fillRect(0, h - bar, w, bar); break; }
    default: return src;
  }
  return out;
}
