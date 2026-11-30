// 文字をWebGLのシェーダーで「ヌルヌル」させ、過去の発話を画面の奥へ遠ざけて描く。
//
// しくみ：
//   1. 発話（人間の入力1つ、AIの返答1つ）ごとにまとまりを作り、それぞれに奥行き z を持たせる。
//      新しい発話が来るたびに、古いものは一段奥へ行き、そのあともゆっくり奥へ流れ続ける。
//      奥のものほど小さく（遠近法）、消失点へ寄り、ボケて（被写界深度）、薄くなる（霧）。
//   2. 文字を裏の2D canvasに描く（R＝文字の濃さ、G＝「出たて」の度合い）。ボケは ctx.filter で付ける。
//   3. それをテクスチャにして、フラグメントシェーダーで
//      ・流れるノイズで画素をずらす（出たての文字だけ。落ち着いたら止まる。声の大きさとは連動しない）
//      ・出たての文字は、ぼかして閾値をかけた「液体の塊」から形が固まる
//   4. 文字の位置は毎フレーム目標へなめらかに近づく（行が変わると文字が滑って移動する）
//
// 見た目の調整は、下の DEPTH の数字を変える。WebGL2が使えないときは、揺れなしで描く。


const FONT_FAMILY = '"Hiragino Mincho ProN", "Hiragino Mincho Pro", "Yu Mincho", "YuMincho", serif';
const NO_LINE_START = "。、，．,.！？!?」』）)ー〜…ぁぃぅぇぉっゃゅょァィゥェォッャュョ";

const VERT = `#version 300 es
in vec2 p;
out vec2 uv;
void main() {
  uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 o;
uniform sampler2D tex;
uniform vec2 res;      // 画素数
uniform float time;
uniform float amount;  // 出たての文字のヌルヌル度（コンソールで調整）
uniform float scale;   // 文字の大きさ（画素）

// 3Dシンプレックスノイズ（webgl-noise）
//      Author : Ian McEwan, Ashima Arts.
//  Maintainer : stegu (Stefan Gustavson)
//     License : Copyright (C) 2011 Ashima Arts. All rights reserved.
//               Distributed under the MIT License. See THIRD_PARTY_NOTICES.md.
//               https://github.com/ashima/webgl-noise
//               https://github.com/stegu/webgl-noise
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 10.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

// 流れ場（2オクターブ）
vec2 flow(vec2 q, float t) {
  vec2 d = vec2(snoise(vec3(q, t)), snoise(vec3(q + 17.3, t)));
  d += 0.5 * vec2(snoise(vec3(q * 2.3 + 3.1, t * 1.4)), snoise(vec3(q * 2.3 - 7.7, t * 1.4)));
  return d;
}

void main() {
  vec2 q = uv * res / scale;
  float t = time * 0.22;

  // この辺りの文字が「出たて」か（ぼかしたG）。減衰しきったら、きっちり0にして止める
  float fresh = clamp((textureLod(tex, uv, 3.5).g * 5.0 - 0.05) / 0.95, 0.0, 1.0);

  // 流れに沿って画素をずらす。出たての文字だけ。落ち着いた文字は動かさない（声の大きさとも連動しない）
  vec2 d = flow(q * 0.8, t);
  float amp = scale * 0.20 * amount * fresh;
  vec2 uv2 = uv + d * amp / res;

  float sharp = texture(tex, uv2).r;
  // 液体の塊：ぼかしてから閾値をかけると、近い形がくっついてトロッとする
  float blurred = textureLod(tex, uv2, 2.0 + fresh * 1.5).r;
  float goo = smoothstep(0.10, 0.42, blurred) * 0.9;
  float v = mix(sharp, max(sharp, goo), fresh);

  // 流れの後ろに薄く尾を引く
  vec2 back = d * scale * 0.035 * amount * fresh / res;
  v = max(v, texture(tex, uv2 - back).r * 0.35);
  v = max(v, texture(tex, uv2 - back * 2.0).r * 0.15);

  o = vec4(vec3(v), v);
}`;


// ------------------------------------------------------------------ 奥行きの調整用の定数
// 過去の発話は、奥行き z をもって画面の奥へ遠ざかる。z=0 が手前（いまの発話）。
export const DEPTH = {
  Z_STEPS: [0, 1.0, 2.2, 3.6, 6.0], // 新しい順の段ごとの奥行き（0=いま、1=ひとつ前、2=ふたつ前…）
  FOCAL: 1.6,       // 遠近の強さ：大きさ = FOCAL / (FOCAL + z)。z=1で0.62倍、z=2.2で0.42倍
  FOG: 0.6,         // 霧：不透明度 = exp(-FOG * z)。z=1で0.55、z=2.2で0.27
  BLUR: 0.024,      // 被写界深度：ぼかし[px] = BLUR * 文字サイズ * z
  VP_Y: 0.1,        // 消失点の高さ（画面の高さに対する割合）
  PULL: 0.55,       // 奥へ行くほど消失点へ吸い寄せる強さ（0で平面に積むだけ）
  DRIFT: 0.035,     // 過去の発話が奥へ流れ続ける速さ（z/秒）。放っておくと霧に消える
  GONE_Z: 5.0,      // これより奥で見えなくなったら捨てる
  MOVE: 3.2,        // 奥行きが目標へ近づく速さ
  GAP: 0.35,        // 発話と発話の間隔（文字サイズに対する割合、手前での値）
  CENTER_Y: 0.47,   // いまの発話の中心の高さ（画面の高さに対する割合）
  MAX_H: 0.42,      // いまの発話がこれより高くなったら縮めて収める（画面の高さに対する割合）
  WAIT_ALPHA: 0.45, // 返答待ちのあいだ、自分の入力をこの濃さにする
};

export class FluidText {
  constructor(canvas, srEl) {
    this.canvas = canvas;
    this.sr = srEl; // 読み上げソフト用の見えない文字
    this.groups = []; // 発話のまとまり。古い順
    this.nextId = 0;
    this.waiting = false;
    this.amount = 1.0;
    this.settleMs = 220; // 出たての「ヌルヌル」が減衰する速さ（小さいほど急）
    this.measure = new Map();
    this.last = performance.now();
    this.layers = []; // ぼかし用の裏canvas

    this.src = document.createElement("canvas");
    this.gl = this._initGL();
    this.ctx = this.gl ? this.src.getContext("2d") : canvas.getContext("2d");

    addEventListener("resize", () => this._resize());
    this._resize();
    document.fonts?.ready?.then(() => this.measure.clear());
    requestAnimationFrame((t) => this._frame(t));
  }

  // ------------------------------------------------ 外から呼ぶもの

  /** 人間の入力を手前に出す（それまでの発話は一段奥へ） */
  pushUser(text) {
    this.waiting = false;
    this._newGroup("user", text, 14);
    this._sr(text);
  }

  /** AIの返答のまとまりを始める（中身は appendReply で足す） */
  startReply() {
    this.waiting = false;
    this._newGroup("reply", "", 0);
  }

  /** 返答に1文を足す。その音声の長さに合わせて1文字ずつ現れる */
  appendReply(text, duration) {
    let g = this.groups.at(-1);
    if (!g || g.kind !== "reply") {
      this.startReply();
      g = this.groups.at(-1);
    }
    const n = [...text].length;
    const step = Math.min(120, (duration * 1000 * 0.85) / Math.max(n, 1));
    const lastAppear = g.chars.length ? g.chars.at(-1).appear : 0;
    const start = Math.max(performance.now(), lastAppear + step);
    this._addChars(g, text, start, step);
    g.text += text;
    this._sr(g.text);
  }

  setWaiting(on) {
    this.waiting = on;
  }

  /** 全部を奥へ流して消す（会話のリセット） */
  clear() {
    for (const g of this.groups) g.extra = DEPTH.GONE_Z + 1;
    this.waiting = false;
    this._sr("");
  }

  setAmount(a) {
    this.amount = Math.max(0, Number(a) || 0);
  }

  setSettle(ms) {
    this.settleMs = Math.max(30, Number(ms) || 220);
  }

  // 前の版の呼び方（デバッグ用に残す）
  setUser(text) { this.pushUser(text); }
  addSentence(text, duration) { this.appendReply(text, duration); }

  // ------------------------------------------------ 内部

  _sr(text) {
    if (this.sr) this.sr.textContent = text;
  }

  _newGroup(kind, text, step) {
    const g = {
      id: this.nextId++, kind, text, chars: [],
      z: 0, drift: 0, extra: 0, // 奥行き（いま／流れた分／リセット分）
      born: performance.now(),
    };
    this.groups.push(g);
    this._addChars(g, text, performance.now(), step);
  }

  _addChars(g, text, start, step) {
    [...text].forEach((ch, i) => {
      g.chars.push({ ch, appear: start + i * step, lx: 0, ly: 0, a: 0, placed: false, fresh: 1 });
    });
  }

  _resize() {
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    this.W = Math.round(this.canvas.clientWidth * this.dpr);
    this.H = Math.round(this.canvas.clientHeight * this.dpr);
    this.canvas.width = this.src.width = this.W;
    this.canvas.height = this.src.height = this.H;
    for (const l of this.layers) { l.width = this.W; l.height = this.H; }
    const vw = this.canvas.clientWidth / 100;
    this.size = Math.max(28, Math.min(4.6 * vw, 96)) * this.dpr;
    this.measure.clear();
    for (const g of this.groups) for (const c of g.chars) c.placed = false;
  }

  _font(px) {
    return `300 ${px}px ${FONT_FAMILY}`;
  }

  _adv(ch) {
    let w = this.measure.get(ch);
    if (w === undefined) {
      this.ctx.font = this._font(this.size);
      w = this.ctx.measureText(ch).width;
      this.measure.set(ch, w);
    }
    return w + this.size * 0.06; // 字間 0.06em
  }

  // グループを、手前（大きさ1）で中央揃え・折り返しにしたときの文字の位置（グループ中心からの相対）
  _layoutGroup(g) {
    const maxW = Math.min(this.W * 0.92, this.W - this.size);
    const lines = [[]];
    let w = 0;
    for (const c of g.chars) {
      const adv = this._adv(c.ch);
      if (w + adv > maxW && lines.at(-1).length && !NO_LINE_START.includes(c.ch)) {
        lines.push([]);
        w = 0;
      }
      lines.at(-1).push(c);
      w += adv;
    }
    const lh = this.size * 1.45;
    const h = lines.length * lh;
    let y = -h / 2 + lh / 2;
    for (const line of lines) {
      const lw = line.reduce((s, c) => s + this._adv(c.ch), 0) - this.size * 0.06;
      let x = -lw / 2;
      for (const c of line) {
        c.tx = x;
        c.ty = y;
        x += this._adv(c.ch);
      }
      y += lh;
    }
    g.h = g.chars.length ? h : 0;
  }

  _frame(now) {
    requestAnimationFrame((t) => this._frame(t));
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const D = DEPTH;

    // 1) 奥行き：新しい順に段を決め、目標の z へ近づける。過去の発話は奥へ流れ続ける
    const n = this.groups.length;
    this.groups.forEach((g, i) => {
      const rank = n - 1 - i;
      if (rank >= 1) g.drift += D.DRIFT * dt;
      const base = D.Z_STEPS[Math.min(rank, D.Z_STEPS.length - 1)];
      const tz = base + (rank >= 1 ? g.drift : 0) + g.extra;
      g.z += (tz - g.z) * (1 - Math.exp(-dt * D.MOVE));
      g.s = D.FOCAL / (D.FOCAL + Math.max(0, g.z));
      g.fog = Math.exp(-D.FOG * Math.max(0, g.z));
      if (rank === 0 && this.waiting && g.kind === "user") g.fog *= D.WAIT_ALPHA;
      g.blur = D.BLUR * this.size * Math.max(0, g.z);
    });
    this.groups = this.groups.filter((g) => !(g.z > D.GONE_Z && g.fog < 0.03));

    // 2) 文字の並び（手前での相対位置）と、1文字ずつの出現・液体の度合い
    const move = 1 - Math.exp(-dt * 7);
    for (const g of this.groups) {
      this._layoutGroup(g);
      for (const c of g.chars) {
        if (!c.placed) {
          c.lx = c.tx;
          c.ly = c.ty + this.size * 0.12; // 少し下から浮かび上がる
          c.placed = true;
        }
        c.lx += (c.tx - c.lx) * move;
        c.ly += (c.ty - c.ly) * move;
        const ta = now < c.appear ? 0 : 1;
        c.a += (ta - c.a) * (1 - Math.exp(-dt * (ta > c.a ? 6 : 4)));
        c.fresh = now < c.appear ? 1 : Math.exp(-(now - c.appear) / this.settleMs);
      }
    }

    // 3) 画面上の位置：いまの発話を中央に置き、過去の発話をその上へ積む。
    //    奥のものほど小さく、消失点へ吸い寄せる（重ならないよう上から順に押し上げる）
    const vp = this.H * D.VP_Y;
    const front = this.groups.at(-1);
    let fit = 1;
    if (front && front.h > this.H * D.MAX_H) fit = (this.H * D.MAX_H) / front.h;
    let prevTop = null;
    for (let i = this.groups.length - 1; i >= 0; i--) {
      const g = this.groups[i];
      g.k = g.s * (g === front ? fit : 1); // 文字の倍率
      const hh = g.h * g.k;
      let cy;
      if (prevTop === null) {
        cy = this.H * D.CENTER_Y;
      } else {
        const stacked = prevTop - this.size * D.GAP * g.k - hh / 2;
        const pulled = stacked + (vp - stacked) * (1 - g.s) * D.PULL;
        cy = Math.min(stacked, pulled);
      }
      g.cx = this.W / 2;
      g.cy = cy;
      prevTop = cy - hh / 2;
    }

    this._draw();
    if (this.gl) this._render(now);
  }

  _layer(i) {
    while (this.layers.length <= i) {
      const l = document.createElement("canvas");
      l.width = this.W;
      l.height = this.H;
      this.layers.push(l);
    }
    return this.layers[i];
  }

  // 1グループの文字を ctx に描く（R＝濃さ、G＝出たて。WebGLが無いときは白）
  _drawGroup(ctx, g, alphaMul) {
    ctx.font = this._font(this.size * g.k);
    ctx.textBaseline = "middle";
    for (const c of g.chars) {
      const a = c.a * alphaMul;
      if (a < 0.004) continue;
      const x = g.cx + c.lx * g.k;
      const y = g.cy + c.ly * g.k;
      if (this.gl) {
        const fresh = g.z < 0.3 ? c.fresh : 0; // 液体の効果は手前の発話だけ
        ctx.fillStyle = `rgb(${255 * a},${255 * a * fresh},0)`;
      } else {
        ctx.fillStyle = `rgba(255,255,255,${a})`;
      }
      ctx.fillText(c.ch, x, y);
    }
  }

  _draw() {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = "none";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, this.W, this.H);
    if (this.gl) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, this.W, this.H);
      ctx.globalCompositeOperation = "lighter"; // 黒地に足し合わせる（重なっても色が壊れない）
    }
    let li = 0;
    for (const g of this.groups) {
      if (g.fog < 0.004 || !g.chars.length) continue;
      if (g.blur < 0.4) {
        this._drawGroup(ctx, g, g.fog);
        continue;
      }
      // ぼかすグループは裏canvasに描いてから、範囲だけ ctx.filter でぼかして重ねる
      const layer = this._layer(li++);
      const lctx = layer.getContext("2d");
      const hw = Math.min(this.W / 2, (Math.min(this.W * 0.92, this.W - this.size) / 2) * g.k + g.blur * 3 + this.size);
      const hh = (g.h * g.k) / 2 + g.blur * 3 + this.size * g.k;
      const x0 = Math.max(0, Math.floor(g.cx - hw)), y0 = Math.max(0, Math.floor(g.cy - hh));
      const x1 = Math.min(this.W, Math.ceil(g.cx + hw)), y1 = Math.min(this.H, Math.ceil(g.cy + hh));
      if (x1 <= x0 || y1 <= y0) continue;
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.clearRect(x0, y0, x1 - x0, y1 - y0);
      this._drawGroup(lctx, g, 1);
      ctx.filter = `blur(${g.blur.toFixed(1)}px)`;
      ctx.globalAlpha = g.fog;
      ctx.drawImage(layer, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      ctx.filter = "none";
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = "source-over";
  }

  _initGL() {
    const gl = this.canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl) return null;
    const sh = (type, srcText) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, srcText);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    try {
      const prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      gl.useProgram(prog);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, "p");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      this.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      this.u = {};
      for (const n of ["res", "time", "amount", "scale"]) this.u[n] = gl.getUniformLocation(prog, n);
      return gl;
    } catch (e) {
      console.warn("WebGL2のシェーダーを使えないので、効果なしで描きます:", e);
      return null;
    }
  }

  _render(now) {
    const gl = this.gl;
    gl.viewport(0, 0, this.W, this.H);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform2f(this.u.res, this.W, this.H);
    gl.uniform1f(this.u.time, now / 1000);
    gl.uniform1f(this.u.amount, this.amount);
    gl.uniform1f(this.u.scale, this.size);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
