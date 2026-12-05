/* crt.js — WebGL CRT effect for Line Cams.
 *
 * Two passes, one file, no build step:
 *  - Monitor pass: ONE canvas + GL context that docks into whichever
 *    container is active — the rotate-view monitor normally, or an enlarged
 *    grid tile (`.tile.big`) while it is open. The docked image is rendered
 *    into a curved tube: barrel distortion, rounded-corner bezel, chromatic
 *    aberration, device-pixel scanlines that bend with the curvature, RGB
 *    aperture grille, vignette, rolling refresh band, grain, flicker — and
 *    animated static when the camera has no signal. Fit is "cover" in the
 *    fixed-aspect rotate monitor and "contain" (letterboxed) in the
 *    free-aspect enlarged tile.
 *  - Overlay pass: a single fullscreen canvas draws scanlines and grille over
 *    everything, plus per-tile corner-rounded vignettes and staggered rolling
 *    bands (tile rects are uploaded as uniforms, so we never hit the browser's
 *    WebGL context limit). The docked monitor's rect is excluded ("hole") so
 *    effects never double up. Rects are re-drawn on every scroll event so the
 *    boxes stay glued to the tiles while the page moves.
 *
 * Integration is side-effect only: it watches the existing `crt` class on
 * <body> and polls the docked image's `data-src`. If anything fails to init,
 * body never gets the `crt-gl` class and the CSS scanlines in index.html
 * stay in charge.
 */
(function () {
  "use strict";

  var MAX_RECTS = 48;
  var FPS_MIN_MS = 30;              // ~30fps is plenty for slow CRT motion
  var SCROLL_MIN_MS = 8;            // but keep boxes glued while scrolling

  var HASH = [
    "float hash(vec2 p){",
    "  p = fract(p * 0.3183099 + vec2(0.71, 0.113));",
    "  p *= 17.0;",
    "  return fract(p.x * p.y * (p.x + p.y));",
    "}"
  ].join("\n");

  var VS = [
    "attribute vec2 a_pos;",
    "varying vec2 v_uv;",
    "void main(){ v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }"
  ].join("\n");

  /* ---------- monitor pass: image -> curved tube ---------- */
  var MONITOR_FS = [
    "precision mediump float;",
    "varying vec2 v_uv;",
    "uniform sampler2D u_tex;",
    "uniform vec2 u_res;",          // canvas size in device px
    "uniform float u_time;",
    "uniform float u_motion;",      // 0 when prefers-reduced-motion
    "uniform float u_signal;",      // 1 = live image, 0 = static
    "uniform vec4 u_win;",          // sampled window in image uv space
    "uniform vec4 u_bar;",          // drawn image rect in curved-screen uv space
    HASH,
    "vec2 curve(vec2 uv){",
    "  uv = uv * 2.0 - 1.0;",
    "  vec2 off = abs(uv.yx) / vec2(4.6, 3.4);",
    "  uv = uv + uv * off * off;",
    "  return uv * 0.5 + 0.5;",
    "}",
    "void main(){",
    "  vec2 uv = curve(v_uv);",
    "  vec2 cc = abs(v_uv - 0.5) * 2.0;",
    "  float rr = 0.10;",
    "  float sd = length(max(cc - (1.0 - rr), 0.0)) - rr;",   // rounded box SDF
    "  float mask = 1.0 - smoothstep(-0.01, 0.01, sd);",
    "  float out_ = step(uv.x, 0.0) + step(1.0, uv.x) + step(uv.y, 0.0) + step(1.0, uv.y);",
    "  mask *= 1.0 - min(1.0, out_);",
    "  vec3 col;",
    "  if (u_signal > 0.5) {",
    "    vec2 br = (uv - u_bar.xy) / u_bar.zw;",
    "    float inside = step(0.0, br.x) * step(br.x, 1.0) * step(0.0, br.y) * step(br.y, 1.0);",
    "    vec2 ab = (uv - 0.5) * 0.0014;",                     // chromatic aberration
    "    vec2 br1 = (uv + ab - u_bar.xy) / u_bar.zw;",
    "    vec2 br2 = (uv - ab - u_bar.xy) / u_bar.zw;",
    "    col = vec3(",
    "      texture2D(u_tex, clamp(u_win.xy + br1 * u_win.zw, 0.001, 0.999)).r,",
    "      texture2D(u_tex, clamp(u_win.xy + br * u_win.zw, 0.001, 0.999)).g,",
    "      texture2D(u_tex, clamp(u_win.xy + br2 * u_win.zw, 0.001, 0.999)).b);",
    "    col *= inside;",                                     // letterbox bars
    "  } else {",
    "    vec2 p = floor(uv * u_res / 2.5);",                  // dead-feed static
    "    float n = hash(p + vec2(floor(u_time * 18.0) * 3.7, floor(u_time * 18.0) * 1.3));",
    "    col = vec3(n * 0.62 + 0.03);",
    "  }",
    "  float lum = dot(col, vec3(0.299, 0.587, 0.114));",
    "  col = mix(vec3(lum), col, 1.13);",                     // phosphor pop
    "  float py = fract(uv.y * u_res.y / 3.0);",              // scanlines bend with the tube
    "  float dy = min(py, 1.0 - py) * 3.0;",
    "  col *= 1.0 - (1.0 - smoothstep(0.3, 1.0, dy)) * 0.42;",
    "  float fx = fract(uv.x * u_res.x / 3.0);",              // aperture grille
    "  vec3 m3 = vec3(cos(fx * 6.2832), cos((fx - 0.3333) * 6.2832), cos((fx - 0.6667) * 6.2832)) * 0.5 + 0.5;",
    "  col *= mix(vec3(1.0), m3, 0.10);",
    "  float len = length((uv - 0.5) * 2.0);",
    "  col *= 1.0 - 0.30 * pow(len, 1.7);",                   // vignette
    "  float yb = fract(uv.y - u_time * 0.055);",             // rolling refresh band
    "  col += exp(-pow((yb - 0.5) * 6.5, 2.0)) * 0.05 * u_motion;",
    "  float fl = (hash(vec2(floor(u_time * 48.0), 2.0)) - 0.5) * 0.03 * u_motion;",
    "  col *= 1.0 + fl;",                                     // flicker
    "  col += (hash(uv * u_res * 0.25 + floor(u_time * 24.0)) - 0.5) * 0.05 * u_motion;", // grain
    "  gl_FragColor = vec4(col * mask, 1.0);",
    "}"
  ].join("\n");

  /* ---------- overlay pass: fullscreen scanlines + per-tile effects ---------- */
  var OVERLAY_FS = [
    "precision mediump float;",
    "uniform vec2 u_res;",            // canvas size in device px
    "uniform float u_time;",
    "uniform float u_motion;",
    "uniform int u_count;",,
    "uniform vec4 u_rects[" + MAX_RECTS + "];",   // tile rects, device px, y down
    "uniform vec4 u_hole;",           // docked monitor rect: overlay stays out
    HASH,
    "void main(){",
    "  vec2 frag = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);",
    "  float inH = 0.0;",
    "  if (u_hole.z > 0.5) {",
    "    inH = step(u_hole.x, frag.x) * step(frag.x, u_hole.x + u_hole.z)",
    "       * step(u_hole.y, frag.y) * step(frag.y, u_hole.y + u_hole.w);",
    "  }",
    "  float eff = 1.0 - inH;",
    "  float py = fract(frag.y / 3.0);",                      // scanlines, device pitch
    "  float dy = min(py, 1.0 - py) * 3.0;",
    "  float line = (1.0 - smoothstep(0.3, 1.0, dy)) * 0.28 * eff;",
    "  float px = fract(frag.x / 3.0);",                      // aperture grille, additive
    "  vec3 grille = (vec3(cos(px * 6.2832), cos((px - 0.3333) * 6.2832), cos((px - 0.6667) * 6.2832)) * 0.5 + 0.5) * 0.03 * eff;",
    "  float vig = 0.0;",
    "  float band = 0.0;",
    "  for (int i = 0; i < " + MAX_RECTS + "; i++) {",
    "    if (i >= u_count) break;",
    "    vec4 r = u_rects[i];",
    "    vec2 rel = (frag - r.xy) / r.zw;",
    "    float ins = step(0.0, rel.x) * step(rel.x, 1.0) * step(0.0, rel.y) * step(rel.y, 1.0);",
    "    float d = max(abs(rel.x - 0.5), abs(rel.y - 0.5)) * 2.0;",
    "    vig += ins * smoothstep(0.62, 1.0, d) * 0.32;",              // edge falloff,
    "    float ph = fract(rel.y - u_time * 0.085 - hash(vec2(float(i), 3.3)) * 7.0);",
    "    band += ins * exp(-pow((ph - 0.5) * 7.0, 2.0)) * 0.06;", // staggered roll bands
    "  }",
    "  band *= u_motion * eff;",
    "  vig *= eff;",
    "  float n = hash(frag * 0.7 + floor(u_time * 24.0) * vec2(1.3, 2.1));",
    "  float speck = step(0.9965, n) * 0.05 * u_motion * eff;",   // sparse grain
    "  float fl = (hash(vec2(floor(u_time * 48.0), 7.0)) - 0.5) * 0.04 * u_motion;",
    "  float alpha = min(line + vig + speck * 0.5, 0.6) * (1.0 + fl);",
    "  gl_FragColor = vec4((grille + vec3(band + speck)) * (1.0 + fl * 0.5), alpha);",
    "}"
  ].join("\n");

  function compile(gl, type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader compile failed");
    return s;
  }

  function makePass(canvas, fsSrc, attrs) {
    var gl = canvas.getContext("webgl", attrs) || canvas.getContext("experimental-webgl", attrs);
    if (!gl) throw new Error("WebGL context unavailable");
    var prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "link failed");
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    return { gl: gl, prog: prog, u: {} };
  }

  function U(p, name) {
    if (p.u[name] === undefined) p.u[name] = p.gl.getUniformLocation(p.prog, name);
    return p.u[name];
  }

  function dpr() { return Math.min(window.devicePixelRatio || 1, 2); }

  var overlay, monitor;
  var monitorEl, rImg, rotateEl, gridEl, ro;
  var rectData = new Float32Array(MAX_RECTS * 4);
  var raf = 0, last = 0, lastScroll = 0;
  var monitorVisible = false;
  var mql = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

  function active() {
    return document.body.classList.contains("crt") && document.body.classList.contains("crt-gl");
  }

  function kick() {
    if (!raf && active()) raf = requestAnimationFrame(frame);
  }

  function frame(now) {
    raf = 0;
    if (!active()) return;
    var t = now / 1000;
    redock();
    if (monitor.img) {
      var u = monitor.img.dataset.src || monitor.img.getAttribute("src");
      if (u && u !== monitor.url) setUrl(u);
    }
    if (now - last >= FPS_MIN_MS) {
      last = now;
      drawOverlay(t);
      if (monitorVisible) drawMonitor(t);
    }
    raf = requestAnimationFrame(frame);
  }

  /* keep the monitor canvas docked where the UI wants it */
  function redock() {
    var big = rotateEl.hidden ? gridEl.querySelector(".tile.big") : null;
    var el = big || monitorEl;
    var img = big ? big.querySelector("img") : rImg;
    var fit = big ? "contain" : "cover";
    if (monitor.el === el && monitor.fit === fit && monitor.img === img) return;
    monitor.el = el; monitor.fit = fit; monitor.img = img;
    if (monitor.canvas.parentElement !== el) el.appendChild(monitor.canvas);
    if (window.ResizeObserver) { ro.disconnect(); ro.observe(el); }
    sizeMonitor();
    monitor.url = "";                    // re-poll the new image
    monitor.signal = 0;
  }

  /* ---------- overlay ---------- */
  function drawOverlay(t) {
    var gl = overlay.gl, c = overlay.canvas;
    var d = dpr();
    /* The canvas's own laid-out size is the only source of truth. innerWidth
       includes the classic scrollbar, but a fixed inset:0 canvas excludes it,
       which would drift every box toward the right. Scale rects by the exact
       CSS -> backing ratio instead. */
    var cr = c.getBoundingClientRect();
    if (cr.width < 2 || cr.height < 2) return;
    var w = Math.max(2, Math.round(cr.width * d));
    var h = Math.max(2, Math.round(cr.height * d));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    var sx = w / cr.width, sy = h / cr.height;
    gl.viewport(0, 0, w, h);

    var n = 0, tiles = gridEl.querySelectorAll(".tile");
    for (var i = 0; i < tiles.length && n < MAX_RECTS; i++) {
      var r = tiles[i].getBoundingClientRect();
      if (r.width < 40 || r.height < 40) continue;    // skips hidden grid + tiny rects
      rectData[n * 4]     = r.left * sx;
      rectData[n * 4 + 1] = r.top * sy;
      rectData[n * 4 + 2] = r.width * sx;
      rectData[n * 4 + 3] = r.height * sy;
      n++;
    }

    var m = monitor.el.getBoundingClientRect();
    monitorVisible = m.width > 40 && m.height > 40;
    var hx = 0, hy = 0, hw = 0, hh = 0;
    if (monitorVisible) {
      hx = m.left * sx; hy = m.top * sy; hw = m.width * sx; hh = m.height * sy;
    }

    gl.uniform2f(U(overlay, "u_res"), w, h);
    gl.uniform1f(U(overlay, "u_time"), t);
    gl.uniform1f(U(overlay, "u_motion"), mql.matches ? 0 : 1);
    gl.uniform1i(U(overlay, "u_count"), n);
    gl.uniform4fv(U(overlay, "u_rects"), rectData);
    gl.uniform4f(U(overlay, "u_hole"), hx, hy, hw, hh);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /* redraw overlay in lockstep with scrolling so boxes never lag the tiles */
  function onScroll() {
    if (!active()) return;
    var now = performance.now();
    if (now - lastScroll < SCROLL_MIN_MS) return;
    lastScroll = now; last = now;
    drawOverlay(now / 1000);
  }

  /* ---------- monitor ---------- */
  function setUrl(url) {
    if (!url || url === monitor.url) return;
    monitor.url = url;
    var im = new Image();
    im.crossOrigin = "anonymous";
    im.onload = function () { upload(im); };
    im.onerror = function () { monitor.signal = 0; };
    im.src = url;
  }

  function upload(im) {
    var gl = monitor.gl;
    gl.bindTexture(gl.TEXTURE_2D, monitor.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, im);
    } catch (e) {
      monitor.signal = 0;          // tainted or unreadable image -> static
      return;
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    monitor.aspect = im.naturalWidth / im.naturalHeight;
    monitor.signal = 1;
  }

  function drawMonitor(t) {
    var gl = monitor.gl, c = monitor.canvas;
    gl.viewport(0, 0, c.width, c.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, monitor.signal ? monitor.tex : monitor.black);

    var ca = c.width / c.height, ia = monitor.aspect || ca;
    var win = [0, 0, 1, 1], bar = [0, 0, 1, 1];
    if (monitor.fit === "contain") {
      if (ia > ca) bar = [0, (1 - ca / ia) / 2, 1, ca / ia];
      else if (ia < ca) bar = [(1 - ia / ca) / 2, 0, ia / ca, 1];
    } else {                                   // cover
      if (ia > ca) win = [(1 - ca / ia) / 2, 0, ca / ia, 1];
      else if (ia < ca) win = [0, (1 - ia / ca) / 2, 1, ia / ca];
    }

    gl.uniform2f(U(monitor, "u_res"), c.width, c.height);
    gl.uniform1f(U(monitor, "u_time"), t);
    gl.uniform1f(U(monitor, "u_motion"), mql.matches ? 0 : 1);
    gl.uniform1f(U(monitor, "u_signal"), monitor.signal);
    gl.uniform4f(U(monitor, "u_win"), win[0], win[1], win[2], win[3]);
    gl.uniform4f(U(monitor, "u_bar"), bar[0], bar[1], bar[2], bar[3]);
    gl.uniform1i(U(monitor, "u_tex"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function sizeMonitor() {
    var r = monitor.canvas.parentElement.getBoundingClientRect();
    var d = dpr();
    monitor.canvas.width = Math.max(2, Math.round(r.width * d));
    monitor.canvas.height = Math.max(2, Math.round(r.height * d));
  }

  function fail(err) {
    if (err) console.warn("crt.js: WebGL unavailable, using CSS fallback:", err.message || err);
    document.body.classList.remove("crt-gl");
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }

  function init() {
    var oc = document.getElementById("crtOverlay");
    var mc = document.getElementById("glMonitor");
    if (!oc || !mc) return;
    rotateEl = document.getElementById("rotate");
    gridEl = document.getElementById("grid");
    monitorEl = document.getElementById("monitor");
    rImg = document.getElementById("rImg");
    if (!rotateEl || !gridEl || !monitorEl || !rImg) return;

    overlay = makePass(oc, OVERLAY_FS, {
      alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true,
      antialias: false, depth: false, stencil: false
    });
    overlay.canvas = oc;
    monitor = makePass(mc, MONITOR_FS, {
      alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
      preserveDrawingBuffer: true
    });
    monitor.canvas = mc;
    monitor.el = null; monitor.img = null; monitor.fit = "cover";
    monitor.url = ""; monitor.aspect = 0; monitor.signal = 0;

    monitor.tex = monitor.gl.createTexture();
    monitor.black = monitor.gl.createTexture();
    monitor.gl.bindTexture(monitor.gl.TEXTURE_2D, monitor.black);
    monitor.gl.texImage2D(monitor.gl.TEXTURE_2D, 0, monitor.gl.RGB, 1, 1, 0,
      monitor.gl.RGB, monitor.gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0]));

    if (window.ResizeObserver) ro = new ResizeObserver(sizeMonitor);
    redock();
    oc.addEventListener("webglcontextlost", function (e) { e.preventDefault(); fail(); });
    mc.addEventListener("webglcontextlost", function (e) { e.preventDefault(); fail(); });
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });

    // react to the existing UI: crt toggle is the only state we follow
    new MutationObserver(kick).observe(document.body, { attributes: true, attributeFilter: ["class"] });

    document.body.classList.add("crt-gl");
    kick();
  }

  try { init(); } catch (e) { fail(e); }
})();
