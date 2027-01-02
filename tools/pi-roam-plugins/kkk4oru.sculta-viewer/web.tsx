import { defineFacet } from "@earendil-works/pi-roam/v1";
import { BuildIcon, appView } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { ASSETS_PATH, ScultaViewerApp, VIEW_PATH } from "./contract.ts";

type Group = {
  pos: Float32Array;
  nor: Float32Array | null;
  uv: Float32Array | null;
  idx: Uint32Array;
  material: number;
};

type Parsed = {
  groups: Group[];
  images: { mime: string; bytes: Uint8Array }[];
  materials: { tex: number }[];
  min: [number, number, number];
  max: [number, number, number];
};

function parseGlb(buf: ArrayBuffer): Parsed {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a GLB file");
  let off = 12;
  let json: any = null;
  let bin: Uint8Array | null = null;
  let binStart = 0;
  while (off + 8 <= dv.byteLength) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const data = off + 8;
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, data, len)));
    if (type === 0x004e4942) { bin = new Uint8Array(buf, data, len); binStart = data; }
    off = data + len;
  }
  if (!json || !bin) throw new Error("invalid GLB");
  const readAccessor = (idx: number): Float32Array | Uint32Array => {
    const acc = json.accessors[idx];
    const bv = json.bufferViews[acc.bufferView];
    const base = binStart + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const num = acc.type === "VEC3" ? 3 : acc.type === "VEC2" ? 2 : acc.type === "VEC4" ? 4 : 1;
    const comp = acc.componentType;
    const size = comp === 5126 || comp === 5125 ? 4 : comp === 5123 ? 2 : 1;
    const stride = bv.byteStride ?? num * size;
    const out = comp === 5126 ? new Float32Array(acc.count * num) : new Uint32Array(acc.count * num);
    for (let i = 0; i < acc.count; i++) {
      const row = base + i * stride;
      for (let k = 0; k < num; k++) {
        const o = row + k * size;
        const v = comp === 5126 ? dv.getFloat32(o, true) : comp === 5125 ? dv.getUint32(o, true) : comp === 5123 ? dv.getUint16(o, true) : dv.getUint8(o);
        out[i * num + k] = v;
      }
    }
    return out;
  };
  const groups: Group[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (!prim.attributes || prim.attributes.POSITION === undefined) continue;
      const pos = readAccessor(prim.attributes.POSITION) as Float32Array;
      const nor = prim.attributes.NORMAL !== undefined ? (readAccessor(prim.attributes.NORMAL) as Float32Array) : null;
      const uv = prim.attributes.TEXCOORD_0 !== undefined ? (readAccessor(prim.attributes.TEXCOORD_0) as Float32Array) : null;
      const vc = pos.length / 3;
      for (let i = 0; i < pos.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], pos[i + k]);
          max[k] = Math.max(max[k], pos[i + k]);
        }
      }
      let idx: Uint32Array;
      if (prim.indices !== undefined) {
        const raw = readAccessor(prim.indices);
        idx = raw instanceof Uint32Array ? raw : new Uint32Array(raw);
      } else {
        idx = new Uint32Array(vc);
        for (let i = 0; i < vc; i++) idx[i] = i;
      }
      groups.push({ pos, nor, uv, idx, material: prim.material ?? -1 });
    }
  }
  const images: { mime: string; bytes: Uint8Array }[] = [];
  const texSource: number[] = [];
  for (const tex of json.textures ?? []) {
    const src = tex.source ?? -1;
    if (src >= 0 && json.images && json.images[src]) {
      const img = json.images[src];
      if (img.bufferView !== undefined) {
        const bv = json.bufferViews[img.bufferView];
        const start = binStart + (bv.byteOffset ?? 0);
        images.push({ mime: img.mimeType || "image/png", bytes: new Uint8Array(buf, start, bv.byteLength) });
        texSource.push(images.length - 1);
      } else {
        texSource.push(-1);
      }
    } else {
      texSource.push(-1);
    }
  }
  const materials: { tex: number }[] = [];
  for (const m of json.materials ?? []) {
    const ti = m?.pbrMetallicRoughness?.baseColorTexture?.index;
    materials.push({ tex: ti !== undefined && ti >= 0 && ti < texSource.length ? texSource[ti] : -1 });
  }
  return { groups, images, materials, min, max };
}

function mat4Mul(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = v;
    }
  }
  return out;
}

function perspective(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovY / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

function rotationMatrix(yaw: number, pitch: number): Float32Array {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const ry = new Float32Array([cy, 0, sy, 0, 0, 1, 0, 0, -sy, 0, cy, 0, 0, 0, 0, 1]);
  const rx = new Float32Array([1, 0, 0, 0, 0, cp, -sp, 0, 0, sp, cp, 0, 0, 0, 0, 1]);
  return mat4Mul(ry, rx);
}

function ModelCanvas({ name }: { name: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");
  const stateRef = useRef({ yaw: 0.0, pitch: 0.03, zoom: 1.0, panX: 0, panY: 0, mode: "", px: 0, py: 0 });
  const parsedRef = useRef<Parsed | null>(null);
  const [dataVersion, setDataVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    setStatus("loading");
    setError("");
    parsedRef.current = null;
    stateRef.current = { yaw: 0.0, pitch: 0.03, zoom: 1.0, panX: 0, panY: 0, mode: "", px: 0, py: 0 };
    fetch(ASSETS_PATH + "/model/" + encodeURIComponent(name))
      .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.arrayBuffer(); })
      .then((buf) => {
        if (!alive) return;
        parsedRef.current = parseGlb(buf);
        setStatus("ready");
        setDataVersion((v) => v + 1);
      })
      .catch((e) => { if (alive) { setStatus("error"); setError(String(e)); } });
    return () => { alive = false; };
  }, [name]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const parsed = parsedRef.current;
    if (!canvas || !parsed) return;
    const gl = canvas.getContext("webgl", { antialias: true });
    if (!gl) { setStatus("error"); setError("WebGL unavailable"); return; }

    const center = [(parsed.min[0] + parsed.max[0]) / 2, (parsed.min[1] + parsed.max[1]) / 2, (parsed.min[2] + parsed.max[2]) / 2];
    const extent = Math.max(parsed.max[0] - parsed.min[0], parsed.max[1] - parsed.min[1], parsed.max[2] - parsed.min[2]) || 1;
    const norm = parsed.groups.map((g) => {
      const p = new Float32Array(g.pos.length);
      for (let i = 0; i < g.pos.length; i += 3) {
        p[i] = (g.pos[i] - center[0]) / extent;
        p[i + 1] = (g.pos[i + 1] - center[1]) / extent;
        p[i + 2] = (g.pos[i + 2] - center[2]) / extent;
      }
      return p;
    });

    const vsSrc = `attribute vec3 p; attribute vec3 n; attribute vec2 t; uniform mat4 m; uniform mat4 mv; uniform mat4 proj; varying vec3 vn; varying vec2 vt;
      void main(){ vec4 w = m * vec4(p,1.0); gl_Position = proj * mv * w; vn = mat3(m) * n; vt = t; }`;
    const fsSrc = `precision mediump float; varying vec3 vn; varying vec2 vt; uniform sampler2D uTex;
      void main(){ vec4 c = texture2D(uTex, vt); vec3 l = normalize(vec3(0.45, 0.7, 0.85));
        float d = max(dot(normalize(vn), l), 0.0); gl_FragColor = vec4(c.rgb * (0.78 + 0.32 * d), 1.0); }`;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "shader error");
      return s;
    };
    let prog: WebGLProgram;
    try {
      prog = gl.createProgram()!;
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "link error");
    } catch (e) {
      setStatus("error"); setError(String(e)); return;
    }
    gl.useProgram(prog);
    const aP = gl.getAttribLocation(prog, "p");
    const aN = gl.getAttribLocation(prog, "n");
    const aT = gl.getAttribLocation(prog, "t");
    const uM = gl.getUniformLocation(prog, "m");
    const uMV = gl.getUniformLocation(prog, "mv");
    const uProj = gl.getUniformLocation(prog, "proj");
    const uTex = gl.getUniformLocation(prog, "uTex");

    const mkTex = (src: TexImageSource | null) => {
      const tx = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tx);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (src) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([220, 220, 220, 255]));
      return tx;
    };
    const whiteTex = mkTex(null);
    let textures: WebGLTexture[] = [];
    let disposed = false;
    let raf = 0;
    const bitmaps: ImageBitmap[] = [];

    Promise.all(parsed.images.map((im) => createImageBitmap(new Blob([im.bytes], { type: im.mime })))).then((bms) => {
      if (disposed) { bms.forEach((b) => b.close()); return; }
      bitmaps.push(...bms);
      textures = bms.map((bm) => mkTex(bm));
      startRender();
    }).catch((e) => { setStatus("error"); setError("texture: " + String(e)); });

    const gpuGroups = parsed.groups.map((g, gi) => {
      const mk = (arr: Float32Array) => { const b = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); return b; };
      const ib = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      const use16 = norm[gi].length / 3 <= 65535 && g.idx.every ? true : false;
      const idxData = use16 ? new Uint16Array(g.idx) : g.idx;
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxData, gl.STATIC_DRAW);
      return {
        p: mk(norm[gi]),
        n: g.nor ? mk(g.nor) : null,
        t: g.uv ? mk(g.uv) : null,
        i: ib,
        count: g.idx.length,
        type: use16 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT,
        texIdx: g.material >= 0 && parsed.materials[g.material] ? parsed.materials[g.material].tex : -1,
      };
    });

    const startRender = () => {
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.clearColor(0.157, 0.165, 0.212, 1);
      const draw = () => {
        if (disposed) return;
        const st = stateRef.current;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
        const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl.viewport(0, 0, w, h);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        const model = rotationMatrix(st.yaw, st.pitch);
        const dist = 1.9 / st.zoom;
        const view = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, st.panX, st.panY, -dist, 1]);
        const proj = perspective(Math.PI / 4, w / h, 0.05, 20);
        gl.uniformMatrix4fv(uM, false, model);
        gl.uniformMatrix4fv(uMV, false, mat4Mul(view, model));
        gl.uniformMatrix4fv(uProj, false, proj);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform1i(uTex, 0);
        for (const g of gpuGroups) {
          gl.bindBuffer(gl.ARRAY_BUFFER, g.p);
          gl.enableVertexAttribArray(aP);
          gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, 0, 0);
          if (g.n) {
            gl.bindBuffer(gl.ARRAY_BUFFER, g.n);
            gl.enableVertexAttribArray(aN);
            gl.vertexAttribPointer(aN, 3, gl.FLOAT, false, 0, 0);
          } else {
            gl.disableVertexAttribArray(aN);
            gl.vertexAttrib3f(aN, 0, 0.3, 1);
          }
          if (g.t) {
            gl.bindBuffer(gl.ARRAY_BUFFER, g.t);
            gl.enableVertexAttribArray(aT);
            gl.vertexAttribPointer(aT, 2, gl.FLOAT, false, 0, 0);
          } else {
            gl.disableVertexAttribArray(aT);
            gl.vertexAttrib2f(aT, 0, 0);
          }
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.i);
          gl.bindTexture(gl.TEXTURE_2D, g.texIdx >= 0 && textures[g.texIdx] ? textures[g.texIdx] : whiteTex);
          gl.drawElements(gl.TRIANGLES, g.count, g.type, 0);
        }
        raf = requestAnimationFrame(draw);
      };
      raf = requestAnimationFrame(draw);
    };

    const onDown = (e: PointerEvent) => {
      const st = stateRef.current;
      st.mode = e.shiftKey ? "pan" : "orbit";
      st.px = e.clientX;
      st.py = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const onUp = (e: PointerEvent) => {
      stateRef.current.mode = "";
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      const st = stateRef.current;
      if (!st.mode) return;
      const dx = e.clientX - st.px;
      const dy = e.clientY - st.py;
      st.px = e.clientX;
      st.py = e.clientY;
      if (st.mode === "orbit") {
        st.yaw += dx * 0.01;
        st.pitch = Math.max(-1.4, Math.min(1.4, st.pitch + dy * 0.01));
      } else {
        const dist = 1.9 / st.zoom;
        const h = canvas.clientHeight || 600;
        const wpp = (2 * dist * Math.tan(Math.PI / 8)) / h;
        st.panX += dx * wpp;
        st.panY -= dy * wpp;
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stateRef.current.zoom = Math.max(0.4, Math.min(5, stateRef.current.zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("wheel", onWheel);
      bitmaps.forEach((b) => b.close());
      textures.forEach((t) => gl.deleteTexture(t));
      gl.deleteTexture(whiteTex);
      gl.deleteProgram(prog);
    };
  }, [dataVersion, name]);

  return (
    <div style={{ position: "relative", flex: 1, minHeight: 0, background: "#282a36" }}>
      <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block", cursor: "grab" }} />
      {status !== "ready" && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: status === "error" ? "#ff5555" : "#9aa0b5", fontSize: 13 }}>
          {status === "error" ? "Failed to load: " + error : "Loading " + name + "…"}
        </div>
      )}
    </div>
  );
}

function ScultaViewerAppView() {
  const [models, setModels] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [error, setError] = useState<string>("");
  useEffect(() => {
    fetch(ASSETS_PATH).then((r) => r.json()).then((d) => {
      const list = d.models ?? [];
      setModels(list);
      if (list.length && !selected) setSelected(list[0]);
    }).catch((e) => setError(String(e)));
  }, []);
  return (
    <div style={{ display: "flex", height: "100%", background: "#282a36", color: "#f8f8f2", fontFamily: "system-ui" }}>
      <aside style={{ width: 260, borderRight: "1px solid #44475a", padding: 12, overflow: "auto" }}>
        <h2 style={{ marginTop: 0 }}>Sculta Viewer</h2>
        {error && <div style={{ color: "#ff5555" }}>{error}</div>}
        {models.map((m) => (
          <button key={m} onClick={() => setSelected(m)} style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 6, padding: "6px 8px", background: m === selected ? "#44475a" : "transparent", color: "#f8f8f2", border: "1px solid #44475a", borderRadius: 4, cursor: "pointer" }}>{m}</button>
        ))}
      </aside>
      <main style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        {selected ? (
          <>
            <div style={{ display: "flex", gap: 12, padding: 12, alignItems: "flex-start" }}>
              <img src={ASSETS_PATH + "/png/" + encodeURIComponent(selected)} alt={selected} style={{ maxWidth: 160, borderRadius: 6, border: "1px solid #44475a" }} />
              <div>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>{selected}</div>
                <div style={{ fontSize: 12, color: "#9aa0b5", marginBottom: 6 }}>drag: rotate · Shift+drag: pan · wheel: zoom</div>
                <a href={ASSETS_PATH + "/glb/" + encodeURIComponent(selected)} style={{ color: "#8be9fd" }}>Download GLB</a>
              </div>
            </div>
            <ModelCanvas name={selected} />
          </>
        ) : <div style={{ padding: 20 }}>No sculta renders found.</div>}
      </main>
    </div>
  );
}

export default defineFacet((_host, self) => {
  appView(self, { id: ScultaViewerApp, title: "Sculta Viewer", icon: BuildIcon, component: ScultaViewerAppView });
});
