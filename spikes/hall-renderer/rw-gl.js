/* Rackwalk hall-renderer spike - WebGL 2 helpers and shader sources.
 * Throwaway feasibility code, not product code. */
(function () {
  'use strict';
  var RW = window.RW = window.RW || {};

  var G = RW.glutil = {};

  G.compile = function (gl, type, src, name) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      RW.fail('Shader compile failed (' + name + ', ' + (type === gl.VERTEX_SHADER ? 'vertex' : 'fragment') + '): ' +
        (gl.getShaderInfoLog(sh) || 'no log'));
      return null;
    }
    return sh;
  };

  // Returns { prog, u: {uniformName: location} } or null (failure is written to #error).
  G.program = function (gl, vsSrc, fsSrc, name) {
    var vs = G.compile(gl, gl.VERTEX_SHADER, vsSrc, name), fs = G.compile(gl, gl.FRAGMENT_SHADER, fsSrc, name);
    if (!vs || !fs) return null;
    var p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      RW.fail('Program link failed (' + name + '): ' + (gl.getProgramInfoLog(p) || 'no log'));
      return null;
    }
    var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < n; i++) {
      var info = gl.getActiveUniform(p, i), nm = info.name.replace(/\[0\]$/, '');
      u[nm] = gl.getUniformLocation(p, nm);
    }
    return { prog: p, u: u, name: name };
  };

  G.staticBuffer = function (gl, data) {
    var b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return b;
  };

  var SH = RW.shaders = {};
  var FOG_K = '0.012';

  // ---- instanced boxes: racks, servers, switches, beacons, trays, signs, walls
  SH.boxVS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec3 a_nrm;
layout(location=2) in vec3 i_center;
layout(location=3) in vec3 i_half;
layout(location=4) in vec4 i_color;   // rgb + flags in alpha: 0 lit, 1 emissive, 2 emissive and blinking
uniform mat4 u_vp;
uniform vec3 u_cam;
uniform vec3 u_fog;
uniform float u_time;
uniform float u_blink;
out vec3 v_color;
void main() {
  vec3 wp = i_center + a_pos * i_half;
  gl_Position = u_vp * vec4(wp, 1.0);
  float flags = floor(i_color.a * 255.0 + 0.5);
  float light = 0.60 + 0.32 * a_nrm.y + 0.12 * a_nrm.z * a_nrm.z - 0.12 * a_nrm.x * a_nrm.x;
  if (flags > 0.5) {
    light = 1.0;
    if (flags > 1.5 && u_blink > 0.5 && fract(u_time) >= 0.5) light = 0.12;
  }
  float fog = exp(-distance(wp, u_cam) * ${FOG_K});
  v_color = mix(u_fog, i_color.rgb * light, fog);
}`;
  SH.boxFS = `#version 300 es
precision mediump float;
in vec3 v_color;
out vec4 o;
void main() { o = vec4(v_color, 1.0); }`;

  // ---- instanced quads on server faces: status LEDs (kind 0) and the VM marker stripe (kind 1)
  SH.quadVS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_corner;  // -1..1
layout(location=1) in vec3 i_pos;     // centre
layout(location=2) in vec4 i_meta;    // normalized bytes: kind, health, half width mm, half height mm
uniform mat4 u_vp;
uniform vec2 u_viewport;
uniform float u_pxScale;              // proj[1][1] * viewport height / 2
uniform float u_minPx;                // minimum half size in pixels, so LEDs and VM markers never vanish with distance
uniform float u_time;
uniform float u_blink;
uniform vec3 u_pal[4];
out vec3 v_color;
out vec2 v_uv;
out float v_kind;
out float v_fog;
void main() {
  vec4 meta = floor(i_meta * 255.0 + 0.5);
  vec2 hs = meta.zw * 0.001;
  vec4 cc = u_vp * vec4(i_pos, 1.0);
  vec2 px = hs * (u_pxScale / max(cc.w, 0.001));
  if (min(px.x, px.y) >= u_minPx) {
    gl_Position = u_vp * vec4(i_pos + vec3(a_corner * hs, 0.0), 1.0);
  } else {
    vec2 hp = max(px, vec2(u_minPx));
    cc.xy += a_corner * hp * 2.0 * cc.w / u_viewport;
    gl_Position = cc;
  }
  v_uv = a_corner;
  v_kind = meta.x;
  int hi = int(meta.y + 0.5);
  vec3 c = u_pal[hi];
  if (hi == 2 && u_blink > 0.5 && fract(u_time) >= 0.5) c *= 0.12;
  v_color = c;
  v_fog = exp(-cc.w * ${FOG_K});
}`;
  SH.quadFS = `#version 300 es
precision mediump float;
in vec3 v_color;
in vec2 v_uv;
in float v_kind;
in float v_fog;
uniform vec3 u_fog;
out vec4 o;
void main() {
  vec3 c = v_color;
  if (v_kind > 0.5) {
    // VM marker: black/white diagonal hatch, readable without colour vision
    float s = step(0.5, fract((v_uv.y * 0.75 + v_uv.x * 0.5) * 1.5 + 0.25));
    c = mix(vec3(0.08, 0.08, 0.10), vec3(0.90, 0.92, 0.94), s);
  }
  o = vec4(mix(u_fog, c, v_fog), 1.0);
}`;

  // ---- instanced glyph quads from the atlas: rack labels, row signs, component icons, component labels
  SH.glyphVS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_corner;  // 0..1
layout(location=1) in vec3 i_pos;     // lower-left corner as seen by the reader
layout(location=2) in vec4 i_meta;    // normalized bytes: glyph code, colour index (low 4 bits) + flags (high 4 bits),
                                      // glyph height in 0.1 mm as a little-endian 16-bit value
uniform mat4 u_vp;
uniform vec3 u_pal[8];
out vec2 v_uv;
out vec3 v_color;
void main() {
  vec4 meta = floor(i_meta * 255.0 + 0.5);
  float flags = floor(meta.y / 16.0);
  float ci = meta.y - flags * 16.0;
  float icon = step(3.5, flags);          // bit 2: square icon instead of a half-width glyph
  float d = flags - icon * 4.0;           // 0 +X, 1 -X, 2 +Z, 3 -Z: direction the text runs in
  float h = (meta.z + meta.w * 256.0) * 0.0001;
  float w = h * mix(0.5, 1.0, icon);
  vec3 dir = d < 0.5 ? vec3(1.0, 0.0, 0.0) : d < 1.5 ? vec3(-1.0, 0.0, 0.0) : d < 2.5 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 0.0, -1.0);
  vec3 p = i_pos + dir * (a_corner.x * w) + vec3(0.0, a_corner.y * h, 0.0);
  gl_Position = u_vp * vec4(p, 1.0);
  float row = floor(meta.x / 16.0);
  float col = meta.x - row * 16.0;
  v_uv = (vec2(col, row) + vec2(a_corner.x, 1.0 - a_corner.y)) * vec2(0.0625, 0.125);
  v_color = u_pal[int(ci + 0.5)];
}`;
  SH.glyphFS = `#version 300 es
precision mediump float;
uniform sampler2D u_atlas;
in vec2 v_uv;
in vec3 v_color;
out vec4 o;
void main() { o = vec4(v_color, texture(u_atlas, v_uv).r); }`;

  // ---- cables as GL_LINES (static, non-instanced)
  SH.lineVS = `#version 300 es
precision highp float;
layout(location=0) in vec3 a_pos;
layout(location=1) in vec4 a_color;
layout(location=2) in float a_dist;
uniform mat4 u_vp;
uniform vec3 u_fog;
out vec3 v_color;
out float v_dist;
out float v_side;
void main() {
  gl_Position = u_vp * vec4(a_pos, 1.0);
  v_color = mix(u_fog, a_color.rgb, exp(-gl_Position.w * ${FOG_K}));
  v_dist = a_dist;
  v_side = 0.0;
}`;

  // ---- cables as camera-facing ribbons: one instance per segment, expanded in screen space
  SH.ribbonVS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_corner;  // x: 0 start / 1 end, y: -1 / +1 side
layout(location=1) in vec3 i_p0;
layout(location=2) in vec3 i_p1;
layout(location=3) in vec4 i_color;
layout(location=4) in vec2 i_d;       // distance along the cable at p0 and p1 (for dashes)
uniform mat4 u_view;
uniform mat4 u_proj;
uniform vec2 u_viewport;
uniform float u_width;                // metres
uniform float u_minPx;                // minimum width in pixels
uniform float u_near;
uniform vec3 u_fog;
out vec3 v_color;
out float v_dist;
out float v_side;
void main() {
  vec4 v0 = u_view * vec4(i_p0, 1.0);
  vec4 v1 = u_view * vec4(i_p1, 1.0);
  float zn = -u_near;
  v_color = i_color.rgb;
  v_dist = 0.0;
  v_side = 0.0;
  if (v0.z > zn && v1.z > zn) {       // wholly behind the near plane
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  float t0 = 0.0;
  float t1 = 1.0;
  float dz = v1.z - v0.z;
  if (v0.z > zn) t0 = (zn - v0.z) / dz;
  if (v1.z > zn) t1 = (zn - v0.z) / dz;
  vec4 c0 = u_proj * mix(v0, v1, t0);
  vec4 c1 = u_proj * mix(v0, v1, t1);
  vec2 dir = (c1.xy / c1.w - c0.xy / c0.w) * u_viewport;
  float len = length(dir);
  dir = len > 1e-5 ? dir / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float e = a_corner.x;
  vec4 c = mix(c0, c1, e);
  float halfPx = max(u_width * u_proj[1][1] * u_viewport.y * 0.25 / c.w, u_minPx * 0.5);
  c.xy += nrm * (a_corner.y * halfPx * 2.0 * c.w) / u_viewport;
  gl_Position = c;
  v_color = mix(u_fog, i_color.rgb, exp(-c.w * ${FOG_K}));
  v_dist = mix(i_d.x, i_d.y, mix(t0, t1, e));
  v_side = a_corner.y;
}`;

  // DASH variant is used only for the "down" cables, which live at the end of the cable buffers
  SH.cableFS = function (dash) {
    return `#version 300 es
precision highp float;
in vec3 v_color;
in float v_dist;
in float v_side;
out vec4 o;
void main() {
${dash ? '  if (fract(v_dist * 12.5) > 0.5) discard;   // 4 cm on, 4 cm off' : ''}
  o = vec4(v_color * (1.0 - 0.4 * v_side * v_side), 1.0);
}`;
  };

  // ---- floor
  SH.floorVS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_xz;
uniform mat4 u_vp;
out vec2 v_xz;
void main() {
  v_xz = a_xz;
  gl_Position = u_vp * vec4(a_xz.x, 0.0, a_xz.y, 1.0);
}`;
  SH.floorFS = `#version 300 es
precision highp float;
in vec2 v_xz;
uniform vec3 u_cam;
uniform vec3 u_fog;
out vec4 o;
void main() {
  vec2 t = v_xz / 0.6;
  vec2 g = abs(fract(t) - 0.5);
  vec2 fw = fwidth(t);
  vec2 l = smoothstep(vec2(0.5) - fw * 1.5 - 0.02, vec2(0.5), g);
  float line = max(l.x, l.y) * clamp(1.0 - max(fw.x, fw.y) * 2.5, 0.0, 1.0);
  vec3 c = mix(vec3(0.21, 0.22, 0.24), vec3(0.12, 0.13, 0.14), line);
  float d = distance(vec3(v_xz.x, 0.0, v_xz.y), u_cam);
  o = vec4(mix(u_fog, c, exp(-d * ${FOG_K})), 1.0);
}`;

  // ---- glyph atlas: 16 x 8 cells of 32 x 64 px, cell index = character code (icons live below code 32)
  RW.buildAtlas = function (gl) {
    var cw = 32, ch = 64, cv = document.createElement('canvas');
    cv.width = 512; cv.height = 512;
    var x = cv.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, 512, 512);
    x.fillStyle = '#fff';
    x.textAlign = 'center'; x.textBaseline = 'alphabetic';
    x.font = 'bold 46px Consolas, "Lucida Console", "DejaVu Sans Mono", "Courier New", monospace';
    for (var code = 33; code < 127; code++) {
      var cx = (code & 15) * cw, cy = (code >> 4) * ch;
      x.save(); x.beginPath(); x.rect(cx + 1, cy + 1, cw - 2, ch - 2); x.clip();
      x.fillText(String.fromCharCode(code), cx + cw / 2, cy + 48);
      x.restore();
    }
    function iconCell(code, draw) {      // icons are drawn in a 64 x 64 space squeezed into the 32 x 64 cell; shown square
      x.save(); x.translate((code & 15) * cw, (code >> 4) * ch); x.scale(0.5, 1); draw(); x.restore();
    }
    iconCell(1, function () {            // port: socket outline with a core
      x.fillStyle = '#fff'; x.fillRect(6, 6, 52, 52);
      x.fillStyle = '#000'; x.fillRect(14, 14, 36, 36);
      x.fillStyle = '#fff'; x.fillRect(22, 26, 20, 24);
    });
    iconCell(2, function () {            // virtual interface: diamond
      x.fillStyle = '#fff'; x.beginPath(); x.moveTo(32, 5); x.lineTo(59, 32); x.lineTo(32, 59); x.lineTo(5, 32); x.closePath(); x.fill();
      x.fillStyle = '#000'; x.beginPath(); x.arc(32, 32, 9, 0, Math.PI * 2); x.fill();
    });
    iconCell(3, function () { x.fillStyle = '#fff'; x.fillRect(6, 6, 52, 52); });
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 4);
    return tex;
  };
})();
