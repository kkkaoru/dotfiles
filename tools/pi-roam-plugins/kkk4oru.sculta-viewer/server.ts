import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Http, type HttpResponse } from "@earendil-works/pi-roam/v1/server";
import { ASSETS_PATH, VARIANTS_DIR, VIEW_PATH } from "./contract.ts";
import { scultaViewerPlugin } from "./plugin.ts";

function bytesResponse(mime: string, body: Uint8Array, opts?: { headers?: Record<string, string>; inline?: true; download?: string }): HttpResponse {
  return {
    kind: "bytes",
    mime,
    size: body.byteLength,
    read: async (offset: number, length: number) => body.subarray(offset, offset + length),
    ...(opts?.headers ? { headers: opts.headers } : {}),
    ...(opts?.inline ? { inline: true } : {}),
    ...(opts?.download ? { download: opts.download } : {}),
  } as HttpResponse;
}

async function listModels() {
  let entries: { name: string; isDirectory(): boolean }[] = [];
  try { entries = await readdir(VARIANTS_DIR, { withFileTypes: true }); } catch { return []; }
  const out: string[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      await readFile(path.join(VARIANTS_DIR, e.name, "sculta.png"));
      out.push("Rei_" + e.name);
    } catch {}
  }
  return out.sort();
}

function shortName(name: string): string {
  return name.startsWith("Rei_") ? name.slice(4) : name;
}

function validName(name: string | undefined): name is string {
  return typeof name === "string" && /^[A-Za-z0-9_.-]+$/.test(name);
}

const VIEWER_HTML = (name: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Sculta Viewer - ${name}</title>
<style>html,body{margin:0;height:100%;background:#282a36;color:#f8f8f2;font-family:system-ui}canvas{width:100%;height:100%;display:block}header{padding:6px 10px;background:#1f2130;font-size:12px}</style></head>
<body><header>Sculta Viewer · ${name} · drag to rotate</header><canvas id="c"></canvas><script>
(async()=>{
const name = ${JSON.stringify(name)};
const glbUrl = ${JSON.stringify(ASSETS_PATH + "/glb/")} + encodeURIComponent(name);
const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl');
if (!gl) { document.body.innerHTML += '<p>WebGL unavailable</p>'; return; }
const buf = await (await fetch(glbUrl)).arrayBuffer();
const dv = new DataView(buf); let off = 12, json = null, bin = null, binStart = 0;
while (off < dv.byteLength) { const len = dv.getUint32(off, true); const type = dv.getUint32(off + 4, true); const data = off + 8;
  if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, data, len)));
  if (type === 0x004E4942) { bin = new Uint8Array(buf, data, len); binStart = data; }
  off = data + len; }
if (!json || !bin) { document.body.innerHTML += '<p>Invalid GLB</p>'; return; }
const verts = []; const inds = []; let base = 0;
function readAccessor(idx) {
  const acc = json.accessors[idx]; const bv = json.bufferViews[acc.bufferView];
  const byteOff = binStart + (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const comp = acc.componentType; const count = acc.count;
  const num = acc.type === 'VEC3' ? 3 : acc.type === 'VEC2' ? 2 : acc.type === 'VEC4' ? 4 : 1;
  const size = comp === 5126 || comp === 5125 ? 4 : comp === 5123 ? 2 : 1;
  const stride = bv.byteStride || num * size;
  const out = [];
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < num; k++) {
      const o = byteOff + i * stride + k * size;
      out.push(comp === 5126 ? dv.getFloat32(o, true) : comp === 5123 ? dv.getUint16(o, true) : comp === 5125 ? dv.getUint32(o, true) : dv.getUint8(o));
    }
  }
  return { out, num, comp };
}
for (const mesh of json.meshes || []) for (const prim of mesh.primitives || []) {
  if (!prim.attributes || prim.attributes.POSITION === undefined) continue;
  const pos = readAccessor(prim.attributes.POSITION);
  for (let i = 0; i < pos.out.length; i += 3) verts.push(pos.out[i], pos.out[i+1], pos.out[i+2]);
  if (prim.indices !== undefined) { const idx = readAccessor(prim.indices); for (const v of idx.out) inds.push(base + v); }
  else { for (let i = 0; i < pos.out.length / 3; i++) inds.push(base + i); }
  base += pos.out.length / 3;
}
if (!verts.length) { document.body.innerHTML += '<p>No geometry</p>'; return; }
let minx=1e9,miny=1e9,minz=1e9,maxx=-1e9,maxy=-1e9,maxz=-1e9;
for (let i=0;i<verts.length;i+=3){minx=Math.min(minx,verts[i]);maxx=Math.max(maxx,verts[i]);miny=Math.min(miny,verts[i+1]);maxy=Math.max(maxy,verts[i+1]);minz=Math.min(minz,verts[i+2]);maxz=Math.max(maxz,verts[i+2]);}
const cx=(minx+maxx)/2, cy=(miny+maxy)/2, cz=(minz+maxz)/2, s=Math.max(maxx-minx,maxy-miny,maxz-minz)||1;
const norm = new Float32Array(verts.length); for(let i=0;i<verts.length;i+=3){norm[i]=(verts[i]-cx)/s; norm[i+1]=(verts[i+1]-cy)/s; norm[i+2]=(verts[i+2]-cz)/s;}
const vs = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(vs, 'attribute vec3 p; uniform mat4 m; void main(){ gl_Position = m * vec4(p,1.0); }'); gl.compileShader(vs);
const fs = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fs, 'precision mediump float; void main(){ gl_FragColor = vec4(0.74,0.58,0.98,1.0); }'); gl.compileShader(fs);
const prog = gl.createProgram(); gl.attachShader(prog,vs); gl.attachShader(prog,fs); gl.linkProgram(prog); gl.useProgram(prog);
const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, norm, gl.STATIC_DRAW);
let idxArr, idxType;
if (verts.length / 3 <= 65535) { idxArr = new Uint16Array(inds); idxType = gl.UNSIGNED_SHORT; }
else { if (!gl.getExtension('OES_element_index_uint')) { document.body.innerHTML += '<p>WebGL index limit</p>'; return; } idxArr = new Uint32Array(inds); idxType = gl.UNSIGNED_INT; }
const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxArr, gl.STATIC_DRAW);
const loc = gl.getAttribLocation(prog,'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc,3,gl.FLOAT,false,0,0);
let yaw=0.6, pitch=-0.2, drag=false, px=0, py=0;
canvas.addEventListener('pointerdown', e=>{drag=true;px=e.clientX;py=e.clientY;}); addEventListener('pointerup',()=>drag=false);
addEventListener('pointermove', e=>{if(!drag)return; yaw+=(e.clientX-px)*0.01; pitch+=(e.clientY-py)*0.01; px=e.clientX; py=e.clientY;});
function mat(){ const cy=Math.cos(yaw), sy=Math.sin(yaw), cp=Math.cos(pitch), sp=Math.sin(pitch);
 const rY=[cy,0,sy,0, 0,1,0,0, -sy,0,cy,0, 0,0,0,1]; const rX=[1,0,0,0, 0,cp,-sp,0, 0,sp,cp,0, 0,0,0,1];
 const m=[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]; for(let r=0;r<4;r++)for(let c=0;c<4;c++){let v=0;for(let k=0;k<4;k++)v+=rY[k*4+c]*rX[r*4+k]; m[r*4+c]=v;}
 const d=2.6; for(let i=0;i<4;i++) m[i*4+3]/= -d; return new Float32Array(m); }
const mloc = gl.getUniformLocation(prog,'m');
function resize(){ const dpr=Math.min(devicePixelRatio||1,2); canvas.width=canvas.clientWidth*dpr; canvas.height=canvas.clientHeight*dpr; gl.viewport(0,0,canvas.width,canvas.height); }
addEventListener('resize',resize); resize();
gl.enable(gl.DEPTH_TEST); gl.clearColor(0.157,0.165,0.212,1);
function frame(){ resize(); gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT); gl.uniformMatrix4fv(mloc,false,mat()); gl.drawElements(gl.TRIANGLES, inds.length, idxType, 0); requestAnimationFrame(frame); }
frame();
})().catch(e=>{document.body.innerHTML += '<pre>'+e+'</pre>';});
</script></body></html>`;

export default defineFacet((host) => {
  contribute(host, scultaViewerPlugin.id("sculta-viewer-routes"), (self) => {
    self.contribute(Http, {
      routes: {
        [`GET ${ASSETS_PATH}`]: {
          public: true,
          handler: async () => {
            const body = new TextEncoder().encode(JSON.stringify({ models: await listModels() }));
            return bytesResponse("application/json", body);
          },
        },
        [`GET ${ASSETS_PATH}/png/:name`]: {
          public: true,
          handler: async (request) => {
            const name = request.params["name"];
            if (!validName(name)) return { kind: "error", status: 400 };
            try { const data = await readFile(path.join(VARIANTS_DIR, shortName(name), "sculta.png")); return bytesResponse("image/png", data, { inline: true }); }
            catch { return { kind: "error", status: 404 }; }
          },
        },
        [`GET ${ASSETS_PATH}/model/:name`]: {
          public: true,
          handler: async (request) => {
            const name = request.params["name"];
            if (!validName(name)) return { kind: "error", status: 400 };
            try { const data = await readFile(path.join(VARIANTS_DIR, shortName(name), "viewer.glb")); return bytesResponse("model/gltf-binary", data); }
            catch { return { kind: "error", status: 404 }; }
          },
        },
        [`GET ${ASSETS_PATH}/glb/:name`]: {
          public: true,
          handler: async (request) => {
            const name = request.params["name"];
            if (!validName(name)) return { kind: "error", status: 400 };
            try { const data = await readFile(path.join(VARIANTS_DIR, shortName(name), "sculta.glb")); return bytesResponse("model/gltf-binary", data, { download: name + ".glb" }); }
            catch { return { kind: "error", status: 404 }; }
          },
        },
        [`GET ${VIEW_PATH}`]: {
          public: true,
          handler: async (request) => {
            const raw = request.query.get("name") ?? "Rei_Base_Kimono";
            const name = validName(raw) ? raw : "Rei_Base_Kimono";
            return {
              kind: "html",
              body: VIEWER_HTML(name),
              headers: {
                "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'self'",
              },
            } as HttpResponse;
          },
        },
      },
    });
  });
});
