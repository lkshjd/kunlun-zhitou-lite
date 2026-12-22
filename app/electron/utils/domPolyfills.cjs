/**
 * PDF.js 在 Electron 主进程环境运行时需要浏览器 DOM API。
 * 延迟到真正需要解析PDF时才安装polyfill，避免启动时的同步开销。
 */
function installDomPolyfills() {
  if (typeof globalThis.DOMMatrix !== 'undefined') return;

  function clamp(num, min, max) {
    return Math.min(Math.max(num, min), max);
  }

  function degToRad(deg) { return deg * Math.PI / 180; }

  function multiply(a, b) {
    const [a1, a2, a3, a4, a5, a6] = a;
    const [b1, b2, b3, b4, b5, b6] = b;
    return [
      a1 * b1 + a3 * b2, a2 * b1 + a4 * b2,
      a1 * b3 + a3 * b4, a2 * b3 + a4 * b4,
      a1 * b5 + a3 * b6 + a5, a2 * b5 + a4 * b6 + a6,
    ];
  }

  function fromArray(arr) {
    return [
      arr[0] ?? 1, arr[1] ?? 0, arr[2] ?? 0, arr[3] ?? 1, arr[4] ?? 0, arr[5] ?? 0,
    ];
  }

  class DOMMatrix {
    constructor(...args) {
      if (args.length === 1 && typeof args[0] === 'string') {
        this._m = [1, 0, 0, 1, 0, 0];
        const m = args[0].match(/matrix\s*\(\s*([^)]+)\s*\)/i);
        if (m) {
          const parts = m[1].split(/\s*,\s*/).map(Number);
          if (parts.length === 6) this._m = parts;
        }
      } else if (args.length === 1 && Array.isArray(args[0])) {
        this._m = fromArray(args[0]);
      } else if (args.length === 6) {
        this._m = args.map(Number);
      } else {
        this._m = [1, 0, 0, 1, 0, 0];
      }
      this.is2D = true;
      this.isIdentity = this._m.every((v, i) => v === [1, 0, 0, 1, 0, 0][i]);
    }

    get a() { return this._m[0]; }
    get b() { return this._m[1]; }
    get c() { return this._m[2]; }
    get d() { return this._m[3]; }
    get e() { return this._m[4]; }
    get f() { return this._m[5]; }
    get m11() { return this._m[0]; }
    get m12() { return this._m[1]; }
    get m21() { return this._m[2]; }
    get m22() { return this._m[3]; }
    get m41() { return this._m[4]; }
    get m42() { return this._m[5]; }
    set a(v) { this._m[0] = v; }
    set b(v) { this._m[1] = v; }
    set c(v) { this._m[2] = v; }
    set d(v) { this._m[3] = v; }
    set e(v) { this._m[4] = v; }
    set f(v) { this._m[5] = v; }

    multiply(other) { return new DOMMatrix(multiply(this._m, other._m)); }
    translate(tx, ty) { return this.multiply(new DOMMatrix([1, 0, 0, 1, tx || 0, ty || 0])); }
    scale(scaleX, scaleY) {
      const sx = scaleX ?? 1;
      const sy = scaleY ?? scaleX ?? 1;
      return this.multiply(new DOMMatrix([sx, 0, 0, sy, 0, 0]));
    }
    rotate(deg) {
      const r = degToRad(deg || 0);
      const c = Math.cos(r), s = Math.sin(r);
      return this.multiply(new DOMMatrix([c, s, -s, c, 0, 0]));
    }
    transformPoint(p) {
      const [a, b, c, d, e, f] = this._m;
      const x = (p && p.x != null) ? p.x : 0;
      const y = (p && p.y != null) ? p.y : 0;
      return { x: a * x + c * y + e, y: b * x + d * y + f, z: 0, w: 1 };
    }
    toFloat32Array() { return new Float32Array(this._m); }
    toFloat64Array() { return new Float64Array(this._m); }
    toJSON() {
      return { a: this.a, b: this.b, c: this.c, d: this.d, e: this.e, f: this.f, is2D: true, isIdentity: this.isIdentity, m11: this.m11, m12: this.m12, m13: 0, m14: 0, m21: this.m21, m22: this.m22, m23: 0, m24: 0, m31: 0, m32: 0, m33: 1, m34: 0, m41: this.m41, m42: this.m42, m43: 0, m44: 1 };
    }
  }

  class DOMMatrixReadOnly extends DOMMatrix {
    constructor(...args) { super(...args); }
  }

  class DOMPoint {
    constructor(x, y, z, w) {
      this.x = Number(x) || 0;
      this.y = Number(y) || 0;
      this.z = Number(z) || 0;
      this.w = Number(w) || 1;
    }
    matrixTransform(m) { return m.transformPoint(this); }
    toJSON() { return { x: this.x, y: this.y, z: this.z, w: this.w }; }
  }

  class DOMRect {
    constructor(x, y, w, h) {
      this.x = Number(x) || 0;
      this.y = Number(y) || 0;
      this.width = Number(w) || 0;
      this.height = Number(h) || 0;
    }
    get left() { return Math.min(this.x, this.x + this.width); }
    get right() { return Math.max(this.x, this.x + this.width); }
    get top() { return Math.min(this.y, this.y + this.height); }
    get bottom() { return Math.max(this.y, this.y + this.height); }
    static fromRect(o) { return new DOMRect(o?.x, o?.y, o?.width, o?.height); }
    toJSON() { return { x: this.x, y: this.y, width: this.width, height: this.height, left: this.left, right: this.right, top: this.top, bottom: this.bottom }; }
  }

  class DOMRectReadOnly {
    constructor(x, y, w, h) {
      this.x = Number(x) || 0;
      this.y = Number(y) || 0;
      this.width = Number(w) || 0;
      this.height = Number(h) || 0;
    }
    get left() { return Math.min(this.x, this.x + this.width); }
    get right() { return Math.max(this.x, this.x + this.width); }
    get top() { return Math.min(this.y, this.y + this.height); }
    get bottom() { return Math.max(this.y, this.y + this.height); }
    toJSON() { return { x: this.x, y: this.y, width: this.width, height: this.height, left: this.left, right: this.right, top: this.top, bottom: this.bottom }; }
  }

  class DOMQuad {
    constructor(p1, p2, p3, p4) {
      this.p1 = p1 || new DOMPoint();
      this.p2 = p2 || new DOMPoint();
      this.p3 = p3 || new DOMPoint();
      this.p4 = p4 || new DOMPoint();
    }
    getBounds() {
      const xs = [this.p1.x, this.p2.x, this.p3.x, this.p4.x];
      const ys = [this.p1.y, this.p2.y, this.p3.y, this.p4.y];
      const x = Math.min(...xs), y = Math.min(...ys);
      return new DOMRect(x, y, Math.max(...xs) - x, Math.max(...ys) - y);
    }
  }

  globalThis.DOMMatrix = DOMMatrix;
  globalThis.DOMMatrixReadOnly = DOMMatrixReadOnly;
  globalThis.DOMPoint = DOMPoint;
  globalThis.DOMPointReadOnly = DOMPoint;
  globalThis.DOMRect = DOMRect;
  globalThis.DOMRectReadOnly = DOMRectReadOnly;
  globalThis.DOMQuad = DOMQuad;

  if (typeof globalThis.atob === 'undefined') {
    globalThis.atob = (s) => Buffer.from(String(s), 'base64').toString('binary');
    globalThis.btoa = (s) => Buffer.from(String(s), 'binary').toString('base64');
  }
}

// 将polyfill注册为全局可用的延迟初始化
// 通过 require 缓存机制确保只执行一次
module.exports = { installDomPolyfills };
