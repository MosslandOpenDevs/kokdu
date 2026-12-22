import { apply, compose, mul, type Mat } from '../core/math';
import { computeWorldVertices, delaunay, pointInPolygon } from '../core/mesh';
import type { Skeleton } from '../core/skeleton';
import type { BlendMode } from '../core/types';
import type { ImageCache } from './renderer';
import { sourceRect } from './renderer';

const VS = `
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute vec4 a_color;
attribute vec3 a_dark;
uniform mat3 u_view;
varying vec2 v_uv;
varying vec4 v_color;
varying vec3 v_dark;
void main() {
  vec3 p = u_view * vec3(a_pos, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
  v_uv = a_uv;
  v_color = a_color;
  v_dark = a_dark;
}`;

const FS = `
precision mediump float;
uniform sampler2D u_tex;
varying vec2 v_uv;
varying vec4 v_color;
varying vec3 v_dark;
void main() {
  vec4 t = texture2D(u_tex, v_uv);
  vec3 tint = min(t.rgb * v_color.rgb + t.a * v_dark, vec3(t.a));
  gl_FragColor = vec4(tint, t.a) * v_color.a;
}`;

const FLOATS = 11; // pos2 uv2 color4 dark3

const MAX_VERTS = 4096 * 4;
const BLACK = { r: 0, g: 0, b: 0 };

/**
 * WebGL batch renderer for skeletons: textured triangles with per-vertex color,
 * blend modes, and stencil-based clipping. Use when meshes get heavy for Canvas2D.
 */
export class WebGLRenderer {
  readonly gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private aPos: number;
  private aUv: number;
  private aColor: number;
  private aDark: number;
  private uView: WebGLUniformLocation;
  private uTex: WebGLUniformLocation;
  private vbo: WebGLBuffer;
  private ibo: WebGLBuffer;
  private verts = new Float32Array(MAX_VERTS * FLOATS);
  private indices = new Uint16Array(MAX_VERTS * 3);
  private vCount = 0;
  private iCount = 0;
  private curTex: WebGLTexture | null = null;
  private curBlend: BlendMode = 'normal';
  private textures = new Map<HTMLImageElement, WebGLTexture>();
  private view: Mat = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

  constructor(public canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, stencil: true, antialias: true });
    if (!gl) throw new Error('WebGL unavailable');
    this.gl = gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader error');
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link error');
    this.program = prog;
    this.aPos = gl.getAttribLocation(prog, 'a_pos');
    this.aUv = gl.getAttribLocation(prog, 'a_uv');
    this.aColor = gl.getAttribLocation(prog, 'a_color');
    this.aDark = gl.getAttribLocation(prog, 'a_dark');
    this.uView = gl.getUniformLocation(prog, 'u_view')!;
    this.uTex = gl.getUniformLocation(prog, 'u_tex')!;
    this.vbo = gl.createBuffer()!;
    this.ibo = gl.createBuffer()!;
    gl.enable(gl.BLEND);
    // Keep RGB premultiplied through texture filtering, blending and browser compositing.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
  }

  private texture(img: HTMLImageElement): WebGLTexture {
    const gl = this.gl;
    let t = this.textures.get(img);
    if (t) return t;
    t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.textures.set(img, t);
    return t;
  }

  /** Forget uploaded textures (call when images change). */
  invalidateTextures() {
    for (const t of this.textures.values()) this.gl.deleteTexture(t);
    this.textures.clear();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(this.canvas.clientWidth * dpr) || this.canvas.width;
    const h = Math.round(this.canvas.clientHeight * dpr) || this.canvas.height;
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  clear(r = 0, g = 0, b = 0, a = 0) {
    const gl = this.gl;
    gl.clearColor(r * a, g * a, b * a, a);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  }

  /**
   * Draw a skeleton. `origin` is the canvas position (CSS px) of the world origin, `scale` world units → CSS px.
   */
  draw(skeleton: Skeleton, images: ImageCache, origin: { x: number; y: number }, scale: number) {
    const gl = this.gl;
    const w = this.canvas.clientWidth || this.canvas.width;
    const h = this.canvas.clientHeight || this.canvas.height;
    // world -> clip (both Y up)
    this.view = { a: (2 * scale) / w, b: 0, c: 0, d: (2 * scale) / h, tx: (origin.x / w) * 2 - 1, ty: 1 - (origin.y / h) * 2 };
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uView, false, [this.view.a, this.view.b, 0, this.view.c, this.view.d, 0, this.view.tx, this.view.ty, 1]);
    gl.uniform1i(this.uTex, 0);

    const assets = skeleton.data.images;
    let clipEnd: string | null = null;
    let clipping = false;
    const endClip = () => {
      if (!clipping) return;
      this.flush();
      gl.disable(gl.STENCIL_TEST);
      clipping = false;
      clipEnd = null;
    };

    for (const slot of skeleton.drawOrder) {
      const att = skeleton.isBoneActive(slot.bone.data.name) ? skeleton.getAttachment(slot) : undefined;
      if (att) {
        if (att.type === 'clipping') {
          endClip();
          const world = computeWorldVertices(skeleton, slot, att);
          if (world.length >= 6) {
            this.flush();
            this.beginStencil(world, !!att.inverse);
            clipping = true;
            clipEnd = att.endSlot;
          }
        } else if (att.type === 'region' || att.type === 'mesh') {
          const imageName = skeleton.imageFor(slot, att);
          const img = images.get(imageName);
          if (img && slot.color.a > 0.001) {
            const tex = this.texture(img);
            const blend = slot.data.blend ?? 'normal';
            if (tex !== this.curTex || blend !== this.curBlend) {
              this.flush();
              this.curTex = tex;
              this.curBlend = blend;
            }
            const rect = sourceRect(img, assets[imageName]);
            const iw = img.naturalWidth;
            const ih = img.naturalHeight;
            const c = slot.color;
            const dk = slot.darkColor ?? BLACK;
            if (att.type === 'region') {
              const m = mul(slot.bone.world, compose(att.x, att.y, att.rotation, att.scaleX, att.scaleY));
              const hw = att.width / 2;
              const hh = att.height / 2;
              const corners = [
                [-hw, -hh, 0, 1],
                [hw, -hh, 1, 1],
                [hw, hh, 1, 0],
                [-hw, hh, 0, 0],
              ];
              this.ensure(4, 6);
              const base = this.vCount;
              for (const [x, y, u, v] of corners) {
                const p = apply(m, x, y);
                this.pushVertex(p.x, p.y, (rect.x + u * rect.w) / iw, (rect.y + v * rect.h) / ih, c.r, c.g, c.b, c.a, dk);
              }
              this.pushIndices([base, base + 1, base + 2, base, base + 2, base + 3]);
            } else {
              const world = computeWorldVertices(skeleton, slot, att);
              const n = world.length / 2;
              this.ensure(n, att.triangles.length);
              const base = this.vCount;
              for (let i = 0; i < n; i++) {
                this.pushVertex(world[i * 2], world[i * 2 + 1], (rect.x + att.uvs[i * 2] * rect.w) / iw, (rect.y + att.uvs[i * 2 + 1] * rect.h) / ih, c.r, c.g, c.b, c.a, dk);
              }
              this.pushIndices(att.triangles.map((i) => base + i));
            }
          }
        }
      }
      if (clipping && clipEnd === slot.data.name) endClip();
    }
    this.flush();
    endClip();
  }

  private beginStencil(world: Float32Array, inverse = false) {
    const gl = this.gl;
    const pts: [number, number][] = [];
    for (let i = 0; i < world.length; i += 2) pts.push([world[i], world[i + 1]]);
    const tris = delaunay(pts).filter((t) => {
      const cx = (pts[t[0]][0] + pts[t[1]][0] + pts[t[2]][0]) / 3;
      const cy = (pts[t[0]][1] + pts[t[1]][1] + pts[t[2]][1]) / 3;
      return pointInPolygon(cx, cy, pts);
    });
    gl.enable(gl.STENCIL_TEST);
    gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.stencilFunc(gl.ALWAYS, 1, 0xff);
    gl.stencilOp(gl.REPLACE, gl.REPLACE, gl.REPLACE);
    gl.colorMask(false, false, false, false);
    // draw the polygon (any texture works since color is masked)
    this.curTex = this.textures.values().next().value ?? this.whiteTexture();
    this.curBlend = 'normal';
    const base = this.vCount;
    this.ensure(pts.length, tris.length * 3);
    for (const [x, y] of pts) this.pushVertex(x, y, 0, 0, 1, 1, 1, 1, BLACK);
    for (const t of tris) this.pushIndices([base + t[0], base + t[1], base + t[2]]);
    this.flush();
    gl.colorMask(true, true, true, true);
    gl.stencilFunc(inverse ? gl.NOTEQUAL : gl.EQUAL, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  }

  private white: WebGLTexture | null = null;
  private whiteTexture(): WebGLTexture {
    if (this.white) return this.white;
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    this.white = t;
    return t;
  }

  private ensure(v: number, i: number) {
    if (this.vCount + v > MAX_VERTS || this.iCount + i > this.indices.length) this.flush();
  }

  private pushVertex(x: number, y: number, u: number, v: number, r: number, g: number, b: number, a: number, dark: { r: number; g: number; b: number }) {
    const o = this.vCount * FLOATS;
    const d = this.verts;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = u;
    d[o + 3] = v;
    d[o + 4] = r;
    d[o + 5] = g;
    d[o + 6] = b;
    d[o + 7] = a;
    d[o + 8] = dark.r;
    d[o + 9] = dark.g;
    d[o + 10] = dark.b;
    this.vCount++;
  }

  private pushIndices(list: number[]) {
    for (const i of list) this.indices[this.iCount++] = i;
  }

  private flush() {
    if (this.iCount === 0 || !this.curTex) {
      this.vCount = 0;
      this.iCount = 0;
      return;
    }
    const gl = this.gl;
    switch (this.curBlend) {
      case 'additive':
        gl.blendFunc(gl.ONE, gl.ONE);
        break;
      case 'multiply':
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case 'screen':
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
        break;
      default:
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.curTex);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.verts.subarray(0, this.vCount * FLOATS), gl.DYNAMIC_DRAW);
    const stride = FLOATS * 4;
    gl.enableVertexAttribArray(this.aPos);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(this.aUv);
    gl.vertexAttribPointer(this.aUv, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(this.aColor);
    gl.vertexAttribPointer(this.aColor, 4, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(this.aDark);
    gl.vertexAttribPointer(this.aDark, 3, gl.FLOAT, false, stride, 32);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indices.subarray(0, this.iCount), gl.DYNAMIC_DRAW);
    gl.drawElements(gl.TRIANGLES, this.iCount, gl.UNSIGNED_SHORT, 0);
    this.vCount = 0;
    this.iCount = 0;
  }

  dispose() {
    this.invalidateTextures();
    const gl = this.gl;
    gl.deleteBuffer(this.vbo);
    gl.deleteBuffer(this.ibo);
    gl.deleteProgram(this.program);
  }
}
