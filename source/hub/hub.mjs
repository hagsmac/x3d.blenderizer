// Blenderizer v2 hub: serves the page, holds the one TCP link to Blender, caches by content hash, falls back to baked results.
//   node hub/hub.mjs [--port 8930] [--test]          serve
//   node hub/hub.mjs --bake                          ask a live Blender for the fallback set (scenes/<id>/bake/)
// --test adds /api/test/* routes for the witnesses' failing controls (freeze the heartbeat). No dependencies.
import http from 'node:http';
import net from 'node:net';
import vm from 'node:vm';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { toUsd, roundTrip } from './usd.mjs';
import { makeAgent, applyPatch } from './agent.mjs';
import { makeMuse } from './muse.mjs';
import { POLISH } from './polish.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, linkSync, copyFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORK = resolve(ROOT, '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const PORT = Number(process.env.BLENDERIZER_HTTP_PORT || arg('--port', 8930)), HOST = process.env.BLENDERIZER_HOST || '127.0.0.1', PUBLIC = process.env.BLENDERIZER_PUBLIC === '1', BPORT = Number(process.env.BLENDERIZER_PORT || 8931), TEST = process.argv.includes('--test');
const sha = (s) => createHash('sha256').update(s).digest('hex');
// BLENDERIZER_DATA moves everything the hub writes (cache/, accret/) off the checkout: a hosted Space points it at a folder it
// syncs to a private dataset (space/persist.py), so what the agents produce survives a restart
const DATA = process.env.BLENDERIZER_DATA ? resolve(process.env.BLENDERIZER_DATA) : ROOT;
const CACHE = join(DATA, 'cache'); mkdirSync(CACHE, { recursive: true });
export const DEFAULT_CAM = { target: [0, 0.55, 0], yaw: 0.6, pitch: 0.62, dist: 6.4, fov: 0.7854 };
// G5's captures are whole small worlds (a garden, a lawn): framed the way the Dec 2 x3d.wgpu orbit framed them
const SCENE_CAM = { G11: { target: [-2.1, 2.2, -2.8], yaw: 0.25, pitch: 0.18, dist: 9.5, fov: 1.1 },   // the bloom on the floor, the walls and dome behind
  G10: { target: [-2.1, 4, -2.8], yaw: 0, pitch: -0.2, dist: 8, fov: 1.2 },   // inside the rotunda: wall circle fitted to the splats (centre -2.1 -2.8, r 11, floor y -1); eye 2.4 up, looking a little up
  G5: { target: [0, 0.4, 0], yaw: 0.8, pitch: 0.3, dist: 5.6, fov: 0.8 }, G6: { target: [1.2, 0.7, 0], yaw: 0.35, pitch: 0.42, dist: 8.6, fov: 0.7854 },
  G7: { target: [0, 0, 0], yaw: 0.5, pitch: 0.8, dist: 7.6, fov: 0.7854 },
  G15: { target: [0, 0.55, 0], yaw: 0.3, pitch: 1.0, dist: 5.4, fov: 0.7854 },   // looking down onto the plate, the way Chladni figures are shown
  G19: { target: [0, 1.5, 0], yaw: 0.55, pitch: 0.28, dist: 5.6, fov: 0.7854 },   // the turning tesseract fills the frame
  G20: { target: [0, 1.0, 0], yaw: 0.5, pitch: 0.2, dist: 5.5, fov: 0.85 },   // low, so the tensegrity reads through the dome's lower bays
  G16: { target: [0, 0.4, 0], yaw: 0.45, pitch: 0.72, dist: 7.2, fov: 0.7854 },   // the two sources and the fan of fringes between them
  G21: { target: [0, 0.9, 0], yaw: 0.2, pitch: 1.12, dist: 6.4, fov: 0.7854 },   // from above, as a harmonograph's pen draws
  G8: { target: [0, 0.35, 0], yaw: 0.6, pitch: 0.62, dist: 9.4, fov: 0.7854 }, G9: { target: [0, 1.4, 0], yaw: 0.7, pitch: 0.48, dist: 21, fov: 0.7854 } };
// the library: authored X3D scenes (library/index.json, built by tools/library-index.mjs) that Blender imports and re-exports
const LIBRARY = (() => { try { return JSON.parse(readFileSync(join(ROOT, 'library', 'index.json'), 'utf8')); } catch (e) { return { sets: {}, scenes: [] }; } })();
const LIB = new Map(LIBRARY.scenes.map((q) => [q.id, q]));
// The library's large scenes use the Polys Director's shorthand (<Repeat>, <Bake>, <InstancedShapes>), which is not X3D:
// an engine that does not know it skips the element and all inside it (found 2026-12-06: every large scene was drawn
// without its baked pieces). The Director's own expanders (vendor/director, unchanged) run here, once per file; the
// expanded copy is also written to cache/lib-expanded, which Blender's importer reads (scenes.build_library).
const MACRO = (() => { const ctx = { window: {} }; vm.createContext(ctx); for (const f of ['repeat.js', 'bake.js']) vm.runInContext(readFileSync(join(ROOT, 'vendor', 'director', f), 'utf8'), ctx, { filename: f }); return ctx.window.Macro; })();
const libRaw = (id) => readFileSync(join(ROOT, 'library', LIB.get(id).set, LIB.get(id).name + '.x3d'), 'utf8');
const LIBX = new Map();
const libDoc = (id) => {
  if (LIBX.has(id)) return LIBX.get(id).x3d;
  const raw = libRaw(id), macro = /<(Repeat|Bake|InstancedShapes)\b/.test(raw);
  let x3d = raw, error = null;
  if (macro) try { x3d = MACRO.expand(raw); } catch (e) { error = e.message; }
  let polish = null; const P = POLISH[LIB.get(id).name]; if (P) { const r = P.apply(x3d); x3d = r.x3d; polish = r.added; }   // hub/polish.mjs: listed on the card
  const L = LIB.get(id), out = join(CACHE, 'lib-expanded', L.set, L.name + '.x3d'); mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, x3d);
  LIBX.set(id, { x3d, macro, error, polish, before: (raw.match(/<Shape\b/g) || []).length, after: (x3d.match(/<Shape\b/g) || []).length });
  return x3d;
};
export const libMacro = (id) => (libDoc(id), LIBX.get(id));
export const camFor = (sid) => ({ ...DEFAULT_CAM, ...(SCENE_CAM[sid] || (LIB.get(sid) || {}).cam || {}), ...((LIB.get(sid) && POLISH[LIB.get(sid).name] || {}).cam || {}) });

// ---------- libraries the page loads from this origin (built once, cached by content) ----------
const LOOM = join(WORK, 'polys-demo', 'loomx');
const WGPU_DIR = existsSync(join(ROOT, 'vendor', 'x3d-web', 'x3d_web_bg.wasm')) ? join(ROOT, 'vendor', 'x3d-web') : join(WORK, 'spatial-glass', 'wgpu');
const LIBS = {
  'bridge.js': () => createRequire(import.meta.url)(join(LOOM, 'x3d.threejs', 'bridge', 'tools', 'bundle.js'))('body'),
  'behaviour-gltf.js': () => readFileSync(join(LOOM, 'x3d.export', 'src', 'behaviour-gltf.js'), 'utf8'),
  // x3d.wgpu: Blenderizer's own build (branch coord-interp: CoordinateInterpolator + read_coords) when present
  'x3d_web.js': () => readFileSync(join(WGPU_DIR, 'x3d_web.js'), 'utf8'),
  'x3d_web_bg.wasm': () => readFileSync(join(WGPU_DIR, 'x3d_web_bg.wasm')),
  'nodes.json': () => readFileSync(join(WORK, 'kits-x3d.loom', 'repo', 'x3d.threejs', 'bridge', 'NODES.json'), 'utf8'),
};
const SPZ_DIR = process.env.BLENDERIZER_SPZ || join(WORK, 'spz-check', 'x3d.spz', 'samples');   // Niantic's samples (not committed)
const SPZ_FILES = { 'hornedlizard.spz': join(SPZ_DIR, 'hornedlizard.spz'), 'racoonfamily.spz': join(SPZ_DIR, 'racoonfamily.spz'),
  'pantheon.spz': process.env.BLENDERIZER_PANTHEON || join(homedir(), 'Downloads', 'ancient-roman-pantheon-interior.spz') };   // G10: World Labs Marble export (not committed)
const libCache = new Map();
// a hosted build (space/) ships these five files pre-built in one folder: read them from there instead
if (process.env.BLENDERIZER_LIBS) for (const n of Object.keys(LIBS)) LIBS[n] = () => readFileSync(join(process.env.BLENDERIZER_LIBS, n), n.endsWith('.wasm') ? undefined : 'utf8');
// x3d.wgpu is rebuilt while the hub runs: its files are re-read when their mtime changes; the rest load once
const LIB_FILES = process.env.BLENDERIZER_LIBS ? {} : { 'x3d_web.js': () => join(WGPU_DIR, 'x3d_web.js'), 'x3d_web_bg.wasm': () => join(WGPU_DIR, 'x3d_web_bg.wasm') };
const lib = (n) => {
  const stamp = LIB_FILES[n] ? statSync(LIB_FILES[n]()).mtimeMs : 0, hit = libCache.get(n);
  if (!hit || hit.stamp !== stamp) libCache.set(n, { stamp, body: LIBS[n]() });
  return libCache.get(n).body;
};

// ---------- Blender link ----------
const state = { blender: 'down', mode: 'simulated', version: null, scene: 'G1', params: [], since: Date.now(), frozen: false, lastPong: 0 };
let sock = null, buf = '', seq = 0;
const waiting = new Map();
const clients = new Set();
const emit = (type, data) => { const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(msg); };
const status = () => ({ blender: state.blender, mode: state.mode, version: state.version, scene: state.scene, scenes: SCENES, cam: camFor(state.scene), params: state.params, since: state.since, frozen: state.frozen });
function setMode(up) {
  const mode = up ? 'live' : 'simulated';
  if (state.mode !== mode) { state.mode = mode; state.blender = up ? 'up' : 'down'; state.since = Date.now(); console.log(`blender ${state.blender} -> ${mode}`); emit('status', status()); }
}
let busy = 0;   // real (non-ping) requests in flight; a hung Blender is still caught: each one has its own timeout
function call(req, timeout = 20000) {
  return new Promise((ok, no) => {
    if (!sock) return no(new Error('blender not connected'));
    const id = ++seq, real = req.op !== 'ping';
    if (real) busy++;   // the link answers one request at a time: pings queue behind a long export, so the heartbeat waits
    const done = () => { if (real) { busy--; state.lastPong = Date.now(); } };
    const t = setTimeout(() => { waiting.delete(id); done(); no(new Error('blender timeout on ' + req.op)); }, timeout);
    waiting.set(id, (r) => { clearTimeout(t); done(); r.ok ? ok(r) : no(new Error(r.error)); });
    sock.write(JSON.stringify({ ...req, id }) + '\n');
  });
}
function connect() {
  if (sock) return;
  const s = net.connect(BPORT, '127.0.0.1');
  s.setEncoding('utf8');
  s.on('connect', async () => {
    sock = s; buf = '';
    try { const h = await call({ op: 'hello' }, 3000); state.version = h.blender; if (!h.scene) await call({ op: 'build', scene: state.scene }, 30000); else if (h.scene !== state.scene) { state.scene = h.scene; simParams = null; agentPatch = null; } /* a restarted hub adopts the scene Blender already holds */ state.params = (await call({ op: 'params' }, 3000)).params; state.lastPong = Date.now(); setMode(true); }
    catch (e) { console.log('hello failed:', e.message); s.destroy(); }
  });
  s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const r = JSON.parse(line); const w = waiting.get(r.id); if (w) { waiting.delete(r.id); w(r); } } catch (e) { console.log('bad line from blender'); } } });
  const gone = () => { if (sock === s) sock = null; setMode(false); };
  s.on('error', gone); s.on('close', gone);
}
// heartbeat: a ping every 250 ms; no pong for HEARTBEAT_MS means Blender is gone (or hung), whatever the socket says.
// 4 s, not 1: a windowed Blender redrawing G5's 200k proxy points in EEVEE can stall its timers for over a second.
const HEARTBEAT_MS = 4000;
setInterval(async () => {
  if (!sock) return connect();
  if (!state.frozen) call({ op: 'ping' }, 1000).then(() => { state.lastPong = Date.now(); }).catch(() => {});
  if (state.blender === 'up' && busy === 0 && Date.now() - state.lastPong > HEARTBEAT_MS) { console.log('heartbeat lost'); setMode(false); try { sock.destroy(); } catch (e) { /* gone */ } sock = null; }
}, 250);

// ---------- operations, live or baked ----------
// exports are cached by content; the writer's and builders' own source is part of the key, so an edited writer never
// gets an old document back
// every builder file counts (found 2026-12-06: gn_more.py edits were served from a stale export cache)
const writerKey = () => sha(['x3dwrite.py', 'scenes.py', 'gn_more.py', 'gn_fuller.py'].map((f) => { try { return readFileSync(join(ROOT, 'addon', 'blenderizer_link', f), 'utf8'); } catch { return ''; } }).join('\0')).slice(0, 12);
const bakeDir = (sid) => join(ROOT, 'scenes', sid, 'bake');
const pkey = (params) => sha(JSON.stringify(params.map((p) => [p.name, typeof p.value === 'number' ? +p.value.toFixed(4) : p.value])));
const camKey = (c) => sha(JSON.stringify([c.target.map((v) => +v.toFixed(3)), +c.yaw.toFixed(3), +c.pitch.toFixed(3), +c.dist.toFixed(3), +(c.fov || 0.7854).toFixed(4)]));
function cached(key, make) {
  const f = join(CACHE, key + '.json');
  if (existsSync(f)) return Promise.resolve({ ...JSON.parse(readFileSync(f, 'utf8')), cache: 'hit' });
  return make().then((r) => { try { mkdirSync(CACHE, { recursive: true }); writeFileSync(f, JSON.stringify(r)); } catch (e) { console.log('cache write failed:', e.message); } return { ...r, cache: 'miss' }; });
}
function baked(sid, name) {
  const base = resolve(bakeDir(sid)), f = resolve(base, name + '.json');
  if (!f.startsWith(base + sep)) throw new Error('bad baked name');
  if (!existsSync(f)) throw new Error(`no baked result ${name} for ${sid} (simulated mode has only the baked presets)`);
  return { ...JSON.parse(readFileSync(f, 'utf8')), baked: true };
}
let simParams = null;  // simulated mode: the preset in effect
const SCENES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13', 'G14', 'G15', 'G16', 'G17', 'G18', 'G19', 'G20', 'G21', 'G22', 'G23'];
const X3D_VIEW = process.env.BLENDERIZER_X3D_VIEW || join(WORK, 'wgpu-nbody', 'target', 'debug', 'x3d-view');   // x3d.wgpu's own loader (x3d-scene, Rust), built from this checkout
/** x3d.wgpu's Rust loader on a document: its one-line summary as numbers, plus what it says it skipped. Cached by the document's hash. */
function rustCensus(x3d) {
  const h = sha(x3d), f = join(CACHE, 'rust-' + h + '.json');
  if (existsSync(f)) return Promise.resolve({ ...JSON.parse(readFileSync(f, 'utf8')), cache: 'hit' });
  const doc = join(CACHE, 'doc-' + h + '.x3d'); writeFileSync(doc, x3d);
  return new Promise((ok) => execFile(X3D_VIEW, ['info', doc], { timeout: 60000 }, (err, stdout, stderr) => {
    const text = String(stdout) + String(stderr), m = text.match(/shapes (\d+)\s+meshes (\d+)\s+triangles (\d+)\s+line segments (\d+)\s+points (\d+)\s+lights (\d+)\s+viewpoints (\d+)\s+routes (\d+)/);
    const r = m ? { ok: true, shapes: +m[1], meshes: +m[2], triangles: +m[3], lines: +m[4], points: +m[5], lights: +m[6], viewpoints: +m[7], routes: +m[8], nothingSkipped: /nothing skipped/.test(text), text: text.trim().split('\n').slice(1, 8).join('\n') }
      : { ok: false, refused: true, text: text.trim().split('\n').slice(0, 6).join('\n'), exit: err ? err.code : 0 };
    r.binary = process.env.BLENDERIZER_X3D_VIEW ? 'x3d-view (x3d.wgpu, release build in this image)' : 'x3d-view (x3d.wgpu, work/wgpu-nbody debug build)'; writeFileSync(f, JSON.stringify(r)); ok(r);
  }));
}
// ---------- USD lane (M3) ----------
const NV = process.env.BLENDERIZER_NVIDIA_REPO || join(WORK, 'nvidia-phase1', 'x3d.nVidia');
const MUJOCO_PY = process.env.BLENDERIZER_MUJOCO_PY || join(homedir(), 'Projects', 'x3d', 'x3d_mcp', '.venv', 'bin', 'python');   // mujoco 3.17 lives in x3d_mcp's venv
const USDCFG = { cacheDir: CACHE, nvidiaRepo: NV, python: process.env.BLENDERIZER_USD_PY || join(WORK, 'nvidia-phase1', '.venv', 'bin', 'python'), pxr: process.env.BLENDERIZER_PXR || '/Applications/Blender.app/Contents/Resources/5.3/python/lib/python3.13/site-packages', loom: process.env.BLENDERIZER_LOOM || join(WORK, 'loom-learnings-scivis') };
const BLENDER = process.env.BLENDERIZER_BLENDER || '/Applications/Blender.app/Contents/MacOS/Blender';
const usdaBySha = new Map();
/** The prim tree of a .usda, from its text: def/over/class lines and braces. Plus counts of what makes USD USD. */
function stageTree(text) {
  const nodes = [], stack = []; let depth = 0;
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(def|over|class)\s+(\w+)?\s*"([^"]+)"/);
    if (m) { stack.length = depth; nodes.push({ depth, kind: m[1], type: m[2] || '', name: m[3] }); }
    for (const ch of line) { if (ch === '{') depth++; else if (ch === '}') depth--; }
  }
  const types = nodes.reduce((a, n) => ((a[n.type || n.kind] = (a[n.type || n.kind] || 0) + 1), a), {});
  return { prims: nodes.length, types, timeSampled: (text.match(/\.timeSamples\s*=/g) || []).length, instanceable: (text.match(/instanceable\s*=\s*true/g) || []).length,
    references: (text.match(/prepend references|references\s*=/g) || []).length, top: nodes.filter((n) => n.depth <= 2).slice(0, 60), upAxis: (text.match(/upAxis\s*=\s*"(\w)"/) || [])[1], metersPerUnit: +((text.match(/metersPerUnit\s*=\s*([\d.]+)/) || [])[1] || 0) };
}
const shaMemo = new Map();
function fileSha(f) { const k = f + '|' + statSync(f).mtimeMs; if (!shaMemo.has(k)) shaMemo.set(k, sha(readFileSync(f))); return shaMemo.get(k); }
/** The composed stage's files, strongest root first, under the names its sublayer paths use (an endpoint must keep them). */
function stackFiles(key, baseSha) {
  const dir = join(CACHE, 'usd'), out = [], base = baseSha && usdaBySha.get(baseSha);
  for (const [role, n] of [['usd-stage', key + '.stage.usda'], ['usd-physics', key + '.physics.usda'], ['usd-splats', key + '.splats.usdc']]) if (existsSync(join(dir, n))) out.push({ role, name: n, path: join(dir, n) });
  if (base) out.push({ role: 'usd-base', name: baseSha + '.usda', path: base });
  return out;
}
/** The bridge sources in bridges/<name>/, for tile H: file, bytes, sha (they are shown, never run by the hub). */
function bridgeFiles(name) {
  const root = join(ROOT, 'bridges', name), out = [];
  const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const f = join(d, n.name); if (n.isDirectory()) walk(f); else if (!/README\.txt$/.test(n.name)) { const b = readFileSync(f); out.push({ name: f.slice(root.length + 1), bytes: b.length, lines: b.toString().split('\n').length, sha: sha(b).slice(0, 12) }); } } };
  if (existsSync(root)) walk(root);
  return out;
}
// ---------- bridge manifest: what an outside tool (bridges/unreal, bridges/x3d-edit) pulls, local only, read only ----------
let bridgeScene = null;
function bridgeManifest() {
  if (!bridgeScene) return { ok: false, error: 'no scene yet: open the page once so it grades a scene' };
  const key = sha(bridgeScene.x3d), dir = join(CACHE, 'usd'), files = [{ role: 'x3d', name: 'scene.x3d', url: '/api/bridge/scene.x3d', sha256: key }];
  const base = bridgeScene.sha && usdaBySha.get(bridgeScene.sha);
  if (base) files.push({ role: 'usd-base', name: bridgeScene.sha + '.usda', url: '/api/usda/' + bridgeScene.sha, note: "x3d.nVidia's translation" });
  for (const [role, n] of [['usd-physics', key + '.physics.usda'], ['usd-splats', key + '.splats.usdc'], ['usd-stage', key + '.stage.usda']]) if (existsSync(join(dir, n))) files.push({ role, name: n, url: '/api/usdlayer/' + n });
  const stageJson = join(dir, key + '.stage.json'), st = existsSync(stageJson) ? JSON.parse(readFileSync(stageJson, 'utf8')) : null;
  return { ok: true, schema: 'blenderizer.bridge-manifest/1', hub: `http://127.0.0.1:${PORT}`, scene: bridgeScene.scene, mode: state.mode, at: bridgeScene.at, files,
    open: files.find((f) => f.role === 'usd-stage') ? 'usd-stage' : 'usd-base', camera: camFor(bridgeScene.scene),
    physics: st && st.physics ? { bodies: st.physics.x3d.bodies.map((b) => ({ name: b.name, fixed: b.fixed, mass: b.mass, prim: (st.physics.written[b.name] || {}).prim })), gravity: st.physics.x3d.gravity, contact: st.physics.x3d.contact } : null,
    layers: st ? st.layers : null, note: 'Keep the files side by side under these names: the stage layer names its sublayers by relative path.' };
}
// ---------- the same capture in every splat format on disk (G10): sizes measured, readers named only where this demo reads it ----------
const PANTHEON_DIR = process.env.BLENDERIZER_PANTHEON_DIR || join(homedir(), 'Downloads');
const SPLAT_FORMATS = [
  ['ancient-roman-pantheon-interior.ply', 'PLY (3DGS reference, float32)', 'the training output layout: position, normal, SH DC, opacity, scale, rotation, 4 bytes each', ''],
  ['ancient-roman-pantheon-interior-compressed.ply', 'PLY, chunk-compressed', 'PlayCanvas chunk format: per-256 min/max, packed uint positions and rotations', ''],
  ['ancient-roman-pantheon-interior.splat', '.splat', 'antimatter15 layout: 32 bytes a splat, no view-dependent colour', ''],
  ['ancient-roman-pantheon-interior.ksplat', '.ksplat', 'GaussianSplats3D (mkkellogg) sectioned format', ''],
  ['ancient-roman-pantheon-interior.sog', 'SOG', 'PlayCanvas: attributes packed into WebP images', ''],
  ['ancient-roman-pantheon-interior.spz', 'SPZ (Niantic)', 'quantised and gzipped; what GaussianSplats url points at here', 'x3d.wgpu (Rust decoder) and the Blender link (Python: x3dnv.spz for v2, spzlite for v3, as this file is) both read it; witness 15a compares their counts'],
];
function splatFormats() {
  const n = 500000, rows = SPLAT_FORMATS.map(([f, label, what, readers]) => { const p = join(PANTHEON_DIR, f); const b = existsSync(p) ? statSync(p).size : null; return { file: f, label, what, readers, bytes: b, perSplat: b ? +(b / n).toFixed(1) : null }; });
  const inline = join(dirname(ROOT), '..', 'loom', 'projects', 'gobbler-worlds-within', 'data', 'worlds', 'pantheon', 'pantheon.x3d');
  if (existsSync(inline)) { const b = statSync(inline).size; rows.push({ file: 'pantheon.x3d (gobbler-worlds-within)', label: 'X3D 4.1 GaussianSplats, inline', what: '50,058 splats merged from the 500k, as MFFloat text fields (degree-0 colour only)', readers: 'X_ITE draws it natively; the x3d.webgpu port matched X_ITE at 50 dB PSNR (2026-11-07 receipt)', bytes: b, perSplat: +(b / 50058).toFixed(1), splats: 50058 }); }
  return { ok: true, splats: n, rows };
}
// witness 25's controls: one deliberate break per scene, each of which the grading must catch
function lawsControl(name, x) {
  if (name === 'galton-board') { let i = 0; return x.replace(/(<PositionInterpolator DEF="[^"]+" key="[^"]*" keyValue=")([^"]*)"/g, (m, h, v) => (i++ % 2 ? m : h + v.split(',').map((t) => { const q = t.trim().split(/\s+/).map(Number); return `${(q[0] + 1.8).toFixed(4)} ${q[1]} ${q[2]}`; }).join(', ') + '"')); }   // half the balls land two bins right
  if (name === 'hopf-fibration') return x.replace(/(<PositionInterpolator DEF="I1" key="[^"]*" keyValue=")([^"]*)"/, (m, h, v) => h + v.split(',').map((t) => { const q = t.trim().split(/\s+/).map(Number); return `${q[0] + 9} ${q[1]} ${q[2]}`; }).join(', ') + '"');   // one fibre pulled 9 m away: unlinked from the other 89
  if (name === 'wave-pendulum') return x.replace(/(<TimeSensor DEF="P30" cycleInterval=")([\d.]+)"/, (m, h, c) => h + (+c * 1.03).toFixed(4) + '"');   // pendulum 30 three percent slow
  if (name === 'chaos-fan') { let n = 0; return x.replace(/(<OrientationInterpolator DEF="[^"]+" key="[^"]*" keyValue=")([^"]*)"/, (m, h, v) => { const q = v.split(','); for (let i = Math.floor(q.length * 0.75); i < q.length; i++) { const a = q[i].trim().split(/\s+/).map(Number); a[3] += 0.01; q[i] = ' ' + a.join(' '); n++; } return h + q.join(',').trim() + '"'; }); }   // the way back misses by 0.01 rad
  if (name === 'domino-galaxy') { let i = 0; return x.replace(/(<OrientationInterpolator DEF="[^"]+" key=")0 ([\d.]+) ([\d.]+) ([\d.]+) /g, (m, h, a, b, c) => (i++ % 2 ? m : `${h}0 ${(+a + 0.04).toFixed(4)} ${(+b + 0.04).toFixed(4)} ${(+c + 0.04).toFixed(4)} `)); }   // every other domino 0.36 s late
  if (name === 'life-on-a-torus') return x.replace(/(<PositionInterpolator DEF="[^"]+" key="[^"]*" keyValue="[^"]*?)1 1 1/, '$10.001 0.001 0.001');   // one live cell killed for a generation
  if (name === 'rubik-engine') return x.replace(/(<OrientationInterpolator DEF="[^"]+" key="[^"]*" keyValue="[^,]*, [^,]*, )-1 0 0 1\.5708/, '$1-1 0 0 0.7854');   // one cubie stops half way through a turn
  if (name === 'kinetic-ocean') return x.replace(/(<PositionInterpolator DEF="I2" key="[^"]*" keyValue=")([^"]*)"/, (m, h, v) => h + v.split(',').map((t) => { const q = t.trim().split(/\s+/).map(Number); return `${q[0]} ${(q[1] * 1.5).toFixed(4)} ${q[2]}`; }).join(', ') + '"');   // one column swings half as high again
  if (name === 'seven-shell-firework') { let i = 0; return x.replace(/(<PositionInterpolator DEF="[^"]+" key="[^"]*" keyValue=")([^"]*)("\/>\s*)(?=)/g, (m, h, v, z) => { const ys = v.split(',').map((t) => t.trim().split(/\s+/).map(Number)); if (ys.length < 8 || i++ % 2) return m; const top = Math.max(...ys.map((q) => q[1])); return h + ys.map((q) => `${q[0]} ${(top + (q[1] - top) * 1.5).toFixed(4)} ${q[2]}`).join(', ') + z; }); }   // every other spark falls half as fast again
  if (name === 'fourier-scribe') return x.replace(/(<OrientationInterpolator DEF="[^"]+" key="0 0\.25 0\.5 0\.75 1" keyValue=")([^"]*)"/, (m, h, v) => h + v.split(',').map((t) => { const q = t.trim().split(/\s+/).map(Number); return `${q[0]} ${q[1]} ${q[2]} ${(q[3] * 1.1).toFixed(4)}`; }).join(', ') + '"');   // one arm turns 10 % off its harmonic
  // G scenes (2026-12-06): each control breaks the one thing its witness claims
  const segOf = (x, obj) => { const i = x.search(new RegExp('<IndexedFaceSet DEF="ME_' + obj + '[^"]*"')); return i < 0 ? null : [i, x.indexOf('</IndexedFaceSet>', i)]; };
  const mapPoints = (seg, fn) => seg.replace(/(<Coordinate[^>]*point=")([^"]*)"/, (m, h, v) => { const a = v.trim().split(/\s+/).map(Number), o = []; for (let i = 0; i < a.length; i += 3) o.push(fn(a[i], a[i + 1], a[i + 2]).map((t) => +t.toFixed(6)).join(' ')); return h + o.join(' ') + '"'; });
  const inSeg = (x, obj, fn) => { const r = segOf(x, obj); return r ? x.slice(0, r[0]) + fn(x.slice(r[0], r[1])) + x.slice(r[1]) : x; };
  if (name === 'G20') return inSeg(x, 'G20_Dome', (seg) => seg.replace(/(<Color(?:RGBA)?[^>]*color=")([^"]*)"/, (m, h, v) => { const a = v.trim().split(/\s+/), n = /RGBA/.test(m) ? 4 : 3; for (let i = 0; i < a.length; i += n) [a[i], a[i + 2]] = [a[i + 2], a[i]]; return h + a.join(' ') + '"'; }));   // tension drawn as compression and back
  if (name === 'G15') return x.replace(/(<CoordinateInterpolator DEF="CI_G15_Chladni" key="([^"]*)" keyValue=")([^"]*)"/, (m, h, keys, v) => { const n = keys.trim().split(/\s+/).length, a = v.trim().split(/\s+/), per = a.length / n, first = a.slice(0, per).join(' '); return h + Array(n).fill(first).join(' ') + '"'; });   // the sand never moves
  if (name === 'G19') { const y = inSeg(x, 'G19_Tesseract', (seg) => mapPoints(seg, (a, b, c) => [a * 1.05, b, c])); return y.replace(/(<CoordinateInterpolator DEF="CI_G19_Tesseract" key="[^"]*" keyValue=")([^"]*)"/, (m, h, v) => { const a = v.trim().split(/\s+/).map(Number); for (let i = 0; i < a.length; i += 3) a[i] = +(a[i] * 1.05).toFixed(6); return h + a.join(' ') + '"'; }); }   // the shadow stretched 5 % in x
  if (name === 'G16') return inSeg(x, 'G16_Ripple', (seg) => mapPoints(seg, (a, b, c) => [a, b, a > 0 ? 0.4 + (c - 0.4) * 1.3 : c]));   // one half of the tank 30 % taller
  if (name === 'G21') return inSeg(x, 'G21_Harmonograph', (seg) => mapPoints(seg, (a, b, c) => [a * Math.exp(0.9 * (1.55 - c) / 1.2), b, c]));   // the x pendulums lose their friction (0.01 per radian less damping)
  return x;
}
async function usdOp(req) {
  if (req.op === 'usd') {
    const r = await toUsd({ ...USDCFG, xml: req.x3d });
    if (!r.ok) return { ok: true, usdOk: false, refused: r.refused, notes: r.notes, heal: r.heal, translator: r.translator };
    usdaBySha.set(r.sha, r.usdaPath);
    return { ok: true, usdOk: true, sha: r.sha, bytes: Buffer.byteLength(r.usda), head: r.usda.split('\n').slice(0, 120).join('\n'), tree: stageTree(r.usda), report: { ...r.report, lost: r.report.lost }, notes: r.notes, heal: r.heal, translator: r.translator, cache: r.cache };
  }
  if (req.op === 'mujoco') {   // witness 24: the same X3D RigidBodyPhysics in MuJoCo (tools/x3d_mujoco.py, x3d_mcp's venv)
    if (typeof req.x3d !== 'string' || req.x3d.length > 32e6) throw new Error('x3d text required');
    const q = { x3d: req.x3d, seconds: +req.seconds || 4, keys: Math.min(2000, Math.max(2, req.keys | 0 || 97)), eps: 1e-6, inertia: req.inertia === 'mesh' ? 'mesh' : 'bullet', quick: !!req.quick, target: Array.isArray(req.target) && req.target.length === 3 && req.target.every(Number.isFinite) ? req.target : null };
    const k = sha(JSON.stringify(q) + fileSha(join(ROOT, 'tools', 'x3d_mujoco.py'))), dir = join(CACHE, 'mujoco'), f = join(dir, k + '.json'); mkdirSync(dir, { recursive: true });   // a new converter is a new run
    if (existsSync(f)) return { ...JSON.parse(readFileSync(f, 'utf8')), ran: true, ok: true, key: k, cache: 'hit' };
    return new Promise((ok) => { const p = execFile(MUJOCO_PY, [join(ROOT, 'tools', 'x3d_mujoco.py')], { timeout: 180000, maxBuffer: 256e6 }, (err, out, errout) => {
      let r; try { r = JSON.parse(String(out).trim().split('\n').pop()); } catch { r = { ok: false, error: (String(errout) || String(err)).trim().split('\n').slice(-3).join(' ') }; }
      if (r.ok) { writeFileSync(join(dir, k + '.xml'), r.mjcf); delete r.mjcf; writeFileSync(f, JSON.stringify(r)); }
      ok({ ...r, ran: !!r.ok, ok: true, key: k }); }); p.stdin.end(JSON.stringify(q)); });
  }
  if (req.op === 'scenelaws') {   // witness 25: the physics a scene claims. Library: from its authored keys; G scenes (G15 G16 G19 G20 G21): from Blender's live export and the scene's sliders (tools/scene_laws.py)
    const isG = /^G\d+$/.test(req.id);
    if (!isG && !LIB.has(req.id)) throw new Error('not in the library: ' + req.id);
    let name, x3d, params = null;
    if (isG) {
      if (state.scene !== req.id) return { ok: true, ran: false, error: req.id + ' is not the scene in Blender' };
      name = req.id; const raw = (await op({ op: 'x3d', raw: true })).x3d; x3d = req.control ? lawsControl(name, raw) : raw;
      params = Object.fromEntries(state.params.map((p) => [p.name, p.value]));
    } else { name = LIB.get(req.id).name; x3d = req.control ? lawsControl(name, libRaw(req.id)) : libRaw(req.id); }
    const k = sha(name + '\n' + x3d + JSON.stringify(params) + fileSha(join(ROOT, 'tools', 'scene_laws.py'))), dir = join(CACHE, 'scenelaws'), f = join(dir, k + '.json'); mkdirSync(dir, { recursive: true });
    if (existsSync(f)) return { ...JSON.parse(readFileSync(f, 'utf8')), ran: true, ok: true, key: k, cache: 'hit', control: !!req.control };
    return new Promise((ok) => { const p = execFile(MUJOCO_PY, [join(ROOT, 'tools', 'scene_laws.py')], { timeout: 180000, maxBuffer: 64e6 }, (err, out, errout) => {
      let r; try { r = JSON.parse(String(out).trim().split('\n').pop()); } catch { r = { ok: false, error: (String(errout) || String(err)).trim().split('\n').slice(-3).join(' ') }; }
      if (r.ok) { if (r.mjcf) writeFileSync(join(dir, k + '.xml'), r.mjcf); delete r.mjcf; writeFileSync(f, JSON.stringify(r)); }
      ok({ ...r, ran: !!r.ok, ok: true, key: k, control: !!req.control }); }); p.stdin.end(JSON.stringify({ name, x3d, params })); });
  }
  if (req.op === 'usdjoints') {   // witness 26: the pendulums as a UsdPhysics twin (tools/usd_joints.py, pxr), read back by OpenUSD's physics parser, run in MuJoCo
    if (!LIB.has(req.id)) throw new Error('not in the library: ' + req.id);
    const name = LIB.get(req.id).name; if (!['wave-pendulum', 'chaos-fan'].includes(name)) return { ok: true, ran: false, error: 'no joints for ' + name };
    const r25 = await usdOp({ op: 'scenelaws', id: req.id }); if (!r25.ran) return { ok: true, ran: false, error: 'witness 25 did not run: ' + r25.error };
    const u = await usdOp({ op: 'usd', x3d: libDoc(req.id) }); if (!u.usdOk) return { ok: true, ran: false, error: 'x3d.nVidia refused the scene' };
    let bodies, joints, g;
    if (name === 'wave-pendulum') { g = r25.mj.g0; bodies = r25.pend.map((p) => ({ def: 'B' + p.i, mass: 1, com: [0, -p.L, 0], radius: 0.01, start_rot_z: p.A })); joints = r25.pend.map((p) => ({ name: 'J_B' + p.i, body0: null, body1: 'B' + p.i })); }
    else { g = r25.g_implied; const n = r25.n; bodies = []; joints = [];
      for (let i = 0; i < n; i++) { bodies.push({ def: 'U' + i, mass: 1, com: [0, -3, 0], radius: 0.01 }, { def: 'L' + i, mass: r25.mass_ratio, com: [0, -3, 0], radius: 0.01 }); joints.push({ name: 'J_U' + i, body0: null, body1: 'U' + i }, { name: 'J_L' + i, body0: 'U' + i, body1: 'L' + i }); } }
    const spec = { g, bodies, joints, ...(req.control ? { pivot_shift: [0.05, 0, 0] } : {}) }, base = usdaBySha.get(u.sha), out = join(CACHE, 'usd', u.sha + (req.control ? '.corrupt' : '') + '.twin.usda');
    const k = sha(JSON.stringify(spec) + u.sha + fileSha(join(ROOT, 'tools', 'usd_joints.py')) + fileSha(join(ROOT, 'tools', 'scene_laws.py'))), dir = join(CACHE, 'twin'), f = join(dir, k + '.json'); mkdirSync(dir, { recursive: true });
    if (existsSync(f) && existsSync(out)) return { ...JSON.parse(readFileSync(f, 'utf8')), ran: true, ok: true, cache: 'hit' };
    const runPy = (py, script, input, env) => new Promise((ok) => { const p = execFile(py, [script], { env: { ...process.env, ...env }, timeout: 240000, maxBuffer: 64e6 }, (err, o, e) => {
      try { ok(JSON.parse(String(o).trim().split('\n').pop())); } catch { ok({ ok: false, error: (String(e) || String(err)).trim().split('\n').slice(-3).join(' ') }); } }); p.stdin.end(JSON.stringify(input)); });
    if (existsSync(out)) rmSync(out);   // our own output from an earlier run: Sdf.Layer.CreateNew will not overwrite it
    const parsed = await runPy(USDCFG.python, join(ROOT, 'tools', 'usd_joints.py'), { base, out, ...spec }, { PYTHONPATH: USDCFG.pxr });
    if (!parsed.ok) return { ok: true, ran: false, error: 'pxr: ' + parsed.error };
    const run = await runPy(MUJOCO_PY, join(ROOT, 'tools', 'scene_laws.py'), { name, x3d: libRaw(req.id), twin: parsed, ref: r25 }, {});
    if (!run.ok) return { ok: true, ran: false, error: 'MuJoCo: ' + run.error };
    const { bodies: _b, joints: _j, ...usd } = parsed;
    const res = { name, control: !!req.control, sha: u.sha, twin: u.sha + (req.control ? '.corrupt' : '') + '.twin.usda', usd: { ...usd, bodyCount: Object.keys(_b).length, jointCount: _j.length }, run, ref: { agree_until: r25.mj && r25.mj.agree_until, lyap: r25.lyap, realign: r25.mj && r25.mj.realign_mujoco } };
    writeFileSync(f, JSON.stringify(res)); return { ...res, ran: true, ok: true };
  }
  if (req.op === 'tensegrity') {   // witness 27: G20's six-strut tensegrity as a UsdPhysics twin (tools/usd_tensegrity.py, pxr), read back by OpenUSD's parser, run in MuJoCo
    if (state.scene !== 'G20') return { ok: true, ran: false, error: 'the tensegrity lives in G20' };
    const x3d = (await op({ op: 'x3d', raw: true })).x3d;
    const u = await usdOp({ op: 'usd', x3d }); if (!u.usdOk) return { ok: true, ran: false, error: 'x3d.nVidia refused the scene' };
    const spec = { g: 9.81, half_mass: 0.75, radius: 0.03, k_cable: 3000, tension: 60, k_strut: 2e5, damp: 8, ...(req.control ? { short: { cable: 0, by: 0.08 } } : {}) };
    const base = usdaBySha.get(u.sha), tname = u.sha + (req.control ? '.corrupt' : '') + '.teg.usda', out = join(CACHE, 'usd', tname);
    const k = sha(JSON.stringify(spec) + u.sha + fileSha(join(ROOT, 'tools', 'usd_tensegrity.py')) + fileSha(join(ROOT, 'tools', 'scene_laws.py'))), dir = join(CACHE, 'teg'), f = join(dir, k + '.json'); mkdirSync(dir, { recursive: true });
    if (existsSync(f) && existsSync(out)) return { ...JSON.parse(readFileSync(f, 'utf8')), ran: true, ok: true, cache: 'hit' };
    const runPy = (py, script, input, env) => new Promise((ok) => { const p = execFile(py, [script], { env: { ...process.env, ...env }, timeout: 240000, maxBuffer: 64e6 }, (err, o, e) => {
      try { ok(JSON.parse(String(o).trim().split('\n').pop())); } catch { ok({ ok: false, error: (String(e) || String(err)).trim().split('\n').slice(-3).join(' ') }); } }); p.stdin.end(JSON.stringify(input)); });
    if (existsSync(out)) rmSync(out);   // our own output from an earlier run: Sdf.Layer.CreateNew will not overwrite it
    const parsed = await runPy(USDCFG.python, join(ROOT, 'tools', 'usd_tensegrity.py'), { base, out, ...spec }, { PYTHONPATH: USDCFG.pxr });
    if (!parsed.ok) return { ok: true, ran: false, error: 'pxr: ' + parsed.error };
    const run = await runPy(MUJOCO_PY, join(ROOT, 'tools', 'scene_laws.py'), { x3d: '', teg: parsed, control: !!req.control }, {});
    if (!run.ok) return { ok: true, ran: false, error: 'MuJoCo: ' + run.error };
    writeFileSync(join(dir, k + '.xml'), run.mjcf); delete run.mjcf;
    const { bodies: _b, struts: _s, cables: _c, ...usd } = parsed;
    const res = { control: !!req.control, spec, sha: u.sha, twin: tname, mjcf: '/api/mjcf27/' + k, usd: { ...usd, bodyCount: Object.keys(_b).length, prismatic: _s.length, distance: _c.length, drive: _s[0] && _s[0].drive, cable0: _c[0] && { max: _c[0].max, k: _c[0].k, c: _c[0].c } }, run };
    writeFileSync(f, JSON.stringify(res)); return { ...res, ran: true, ok: true };
  }
  if (req.op === 'usd-render') {   // tile F: OpenUSD's own renderer (Hydra Storm, headless on Metal) draws x3d.nVidia's stage; saved under cache/storm
    // Storm draws through the platform's GPU API: Metal on a Mac. A CPU-only Linux host has no such context (found 2026-12-06: the
    // image's Storm aborts with a C++ length_error), so it says so instead; BLENDERIZER_STORM=1 tries it anyway on a host with a GPU.
    if (process.platform !== 'darwin' && process.env.BLENDERIZER_STORM !== '1') throw unavailable('Hydra Storm needs a GPU context, which this host does not have (on the Mac it runs on Metal)');
    const f = usdaBySha.get(req.sha); if (!f) throw new Error('unknown usda ' + req.sha);
    const dir = join(CACHE, 'storm', req.sha), j = join(dir, 'render.json');
    if (existsSync(j)) return { ...JSON.parse(readFileSync(j, 'utf8')), sha: req.sha, cache: 'hit' };
    return new Promise((ok) => execFile(USDCFG.python, [join(ROOT, 'tools', 'usd_render.py'), f, dir, '480'], { env: { ...process.env, PYTHONPATH: USDCFG.pxr }, timeout: 120000, maxBuffer: 4e6 }, (err, out, errout) => {
      let r; try { r = JSON.parse(String(out).trim().split('\n').pop()); } catch { r = { ok: false, error: (String(errout) || String(err)).trim().split('\n').slice(-3).join(' ') }; }
      r.at = Date.now(); r.via = 'UsdAppUtils.FrameRecorder (the engine inside usdrecord), Hydra Storm on Metal, pxr ' + (r.usd || '?') + ' from Blender';
      if (r.ok) writeFileSync(j, JSON.stringify(r)); ok({ ...r, ok: true, rendered: !!r.ok, sha: req.sha });
    }));
  }
  if (req.op === 'usdstage') {   // tile F's composed stage (tools/usd_stage.py): layer stack, prims, schemas, physics layer
    const base = usdaBySha.get(req.sha); if (!base) throw new Error('unknown usda ' + req.sha);
    if (typeof req.x3d !== 'string') throw new Error('x3d text required');
    const ok0 = sha(req.x3d), dir = join(CACHE, 'usd'), orig = join(dir, ok0 + '.orig.x3d'); if (!existsSync(orig)) writeFileSync(orig, req.x3d);
    const f = join(dir, ok0 + (req.corrupt ? '.corrupt' : '') + '.stage.json');
    if (existsSync(f)) return { ...JSON.parse(readFileSync(f, 'utf8')), key: ok0, cache: 'hit' };
    const spz = Object.entries(SPZ_FILES).filter(([, f]) => existsSync(f)).flatMap(([n, f]) => ['--spz', `${n}=${f}`]);   // allow-listed captures only
    const args = [join(ROOT, 'tools', 'usd_stage.py'), base, orig, dir, ok0, ...spz, ...(req.corrupt ? ['--corrupt'] : [])];
    return new Promise((ok) => execFile(USDCFG.python, args, { env: { ...process.env, PYTHONPATH: USDCFG.pxr }, timeout: 120000, maxBuffer: 64e6 }, (err, out, errout) => {
      const line = String(out).trim().split('\n').pop();
      try { const r = { ok: true, ...JSON.parse(line), corrupt: !!req.corrupt }; writeFileSync(f, JSON.stringify(r)); ok({ ...r, key: ok0, cache: 'miss' }); }
      catch { ok({ ok: false, error: (String(errout) || String(err)).trim().split('\n').slice(-3).join(' ') }); }   // failures are not cached
    }));
  }
  if (req.op === 'package-check') {   // witness 20: the endpoint package, alone in its own folder, composes the hub's stage
    const base = usdaBySha.get(req.sha); if (!base) throw new Error('unknown usda ' + req.sha);
    if (typeof req.x3d !== 'string') throw new Error('x3d text required');
    const key = sha(req.x3d), dir = join(CACHE, 'usd'), stJson = join(dir, key + '.stage.json');
    if (!existsSync(stJson)) throw new Error('compose the stage first (tile F)');
    const layers = stackFiles(key, req.sha), pkg = join(CACHE, 'packages', key.slice(0, 16) + (req.omit ? '-omit' : ''));
    rmSync(pkg, { recursive: true, force: true }); mkdirSync(pkg, { recursive: true });
    // hard links: the package holds real files under the names an endpoint receives (the splat layer can be 100+ MB)
    const put = layers.filter((l) => !(req.omit && l.role === 'usd-base'));
    for (const l of put) { try { linkSync(l.path, join(pkg, l.name)); } catch { copyFileSync(l.path, join(pkg, l.name)); } }
    const root = layers.find((l) => l.role === 'usd-stage');
    return new Promise((ok) => execFile(USDCFG.python, [join(ROOT, 'tools', 'usd_package.py'), pkg, root.name], { env: { ...process.env, PYTHONPATH: USDCFG.pxr }, timeout: 180000, maxBuffer: 16e6 }, (err, out, errout) => {
      let r; try { r = JSON.parse(String(out).trim().split('\n').pop()); } catch { return ok({ ok: false, error: (String(errout) || String(err)).trim().split('\n').slice(-3).join(' ') }); }
      const st = JSON.parse(readFileSync(stJson, 'utf8')), want = st.counts, got = r.counts || { types: {}, schemas: {} };
      const diff = (a = {}, b = {}) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => (a[k] || 0) !== (b[k] || 0)).map((k) => `${k} ${a[k] || 0}→${b[k] || 0}`);
      const d = [...diff(want.types, got.types), ...diff(want.schemas, got.schemas), ...(want.timeSampled !== got.timeSampled ? [`timeSampled ${want.timeSampled}→${got.timeSampled}`] : [])];
      ok({ ...r, ok: true, alone: !!r.ok, resolved: r.resolved || [], missing: r.missing || [], outside: r.outside || [], mute: r.mute || [], counts: r.counts || { prims: 0, types: {}, schemas: {}, timeSampled: 0 }, omitted: req.omit ? 'usd-base' : null, layers: put.map((l) => ({ role: l.role, name: l.name, bytes: statSync(l.path).size })), diff: d, same: !!r.ok && !d.length });   // ok = the hub answered; alone = pxr's verdict
    }));
  }
  if (req.op === 'usdvalidate') {   // witness 10: OpenUSD's own validators; the control strips the stage metadata
    let path = usdaBySha.get(req.sha); if (!path) throw new Error('unknown usda ' + req.sha);
    if (req.corrupt) { const t = readFileSync(path, 'utf8'), bad = t.replace(/^\s*(upAxis|metersPerUnit)\s*=.*$/gm, ''); if (bad === t) throw new Error('no stage metadata to strip'); path = join(CACHE, 'usd', req.sha + '.nometa.usda'); writeFileSync(path, bad); }
    const k = sha('usdval|' + readFileSync(path, 'utf8'));
    return cached(k, () => new Promise((ok) => execFile(USDCFG.python, [join(ROOT, 'tools', 'usd_validate.py'), path], { env: { ...process.env, PYTHONPATH: USDCFG.pxr }, timeout: 120000, maxBuffer: 16e6 }, (err, out, errout) => {
      const line = String(out).trim().split('\n').pop(); try { ok({ ...JSON.parse(line), corrupt: !!req.corrupt }); } catch { ok({ error: (String(errout) || String(err)).trim().split('\n').slice(-3).join(' '), corrupt: !!req.corrupt }); }
    })));
  }
  if (req.op === 'roundtrip') {
    let path = usdaBySha.get(req.sha); if (!path) throw new Error('unknown usda ' + req.sha);
    if (req.corrupt) {   // failing control: one points sample moved 0.25 along x in the .usda before Blender imports it
      // a prim whose points also have time samples is read from the samples, not the default: move a point that is read
      const t = readFileSync(path, 'utf8'), hits = [...t.matchAll(/point3f\[\] points = \[\(/g)].map((m) => m.index);
      const i = hits.find((h) => { const next = t.indexOf('def ', h); return !/points\.timeSamples/.test(t.slice(h, next < 0 ? undefined : next)); }); if (i == null) throw new Error('no static points in this stage');
      const j = t.indexOf('(', i) + 1, k = t.indexOf(',', j), x = parseFloat(t.slice(j, k));
      path = join(CACHE, 'usd', req.sha + '.corrupt.usda'); writeFileSync(path, t.slice(0, j) + String(x + 0.25) + t.slice(k));
    }
    return { ok: true, ...(await roundTrip({ usdaPath: path, cacheDir: CACHE, blender: BLENDER, script: join(ROOT, 'addon', 'roundtrip.py') })), corrupt: !!req.corrupt };
  }
  if (req.op === 'conformance') {   // read x3d.nVidia's committed receipt; never rerun it here (a run rewrites that repo's receipt)
    const dir = join(NV, 'receipts'), f = readdirSync(dir).filter((n) => /^usdconf-\d+-reference\.json$/.test(n)).sort().pop(), d = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const tally = d.cases.reduce((a, c) => ((a[c.status] = (a[c.status] || 0) + 1), a), {});
    return { ok: true, receipt: f, date: d.date, tally, cases: d.cases.length, lost: d.cases.filter((c) => c.status !== 'pass').map((c) => c.name || c.id) };
  }
  if (req.op === 'preflight') {   // tile H: what is ready on THIS Mac for each endpoint. Local probes only: files, one localhost port
    const port = (n) => new Promise((ok) => { const c = net.connect({ host: '127.0.0.1', port: n }); const done = (v) => { c.destroy(); ok(v); }; c.once('connect', () => done(true)); c.once('error', () => done(false)); c.setTimeout(400, () => done(false)); });
    const java = await new Promise((ok) => execFile('/usr/libexec/java_home', [], { timeout: 3000 }, (e, out) => ok(e ? null : String(out).trim())));
    const ue = ['/Users/Shared/Epic Games/UE_5.6'].find((d) => existsSync(d)), jars = existsSync(join(ROOT, 'bridges/x3d-edit/libs')) ? readdirSync(join(ROOT, 'bridges/x3d-edit/libs')).filter((n) => /\.jar$/.test(n)) : [];
    const unity = ['/Applications/Unity Hub.app', '/Applications/Unity'].find((d) => existsSync(d)), x3dedit = ['/Applications/X3D-Edit.app', join(homedir(), 'X3D-Edit')].find((d) => existsSync(d));
    const k = agent.info().mode, rc = await port(30010);
    const R = (endpoint, check, ok, how) => ({ endpoint, check, ok, how });
    return { ok: true, at: new Date().toISOString(), rows: [
      R('Unreal 5.6', 'engine installed', !!ue, ue ? 'found /Users/Shared/Epic Games/UE_5.6' : 'no UE_5.6 under /Users/Shared/Epic Games'),
      R('Unreal 5.6', 'Remote Control listening', rc, rc ? '127.0.0.1:30010 accepted a connection' : '127.0.0.1:30010 closed: start the editor with the Remote Control plugin to run remote_push.py'),
      R('X3D-Edit', 'X3DJSAIL jar in libs/', jars.length > 0, jars.length ? jars.join(', ') : 'none: the bridge compiles without running until the jar is added (a download, needs a yes)'),
      R('X3D-Edit', 'Java runtime', !!java, java ? 'java_home: ' + java.replace(homedir(), '~') : '/usr/libexec/java_home found no JDK'),
      R('X3D-Edit', 'X3D-Edit installed', !!x3dedit, x3dedit ? 'found ' + x3dedit.replace(homedir(), '~') : 'not found in /Applications or ~/X3D-Edit'),
      R('Unity 6000.2', 'Unity installed', !!unity, unity ? 'found ' + unity : 'no Unity Hub in /Applications'),
      R('Cosmos', 'NVIDIA key configured', /live/.test(k), /live/.test(k) ? 'a key is configured (value not read here)' : 'no key: the agent runs SCRIPTED'),
      R('Omniverse · Isaac', 'local install', false, 'cloud only in this plan (M5, needs a spend yes); the package is checked by witness 20 instead'),
    ] };
  }
  if (req.op === 'packages') {   // what each endpoint would receive for this scene: files, bytes, sha256 (no network, nothing sent)
    if (typeof req.x3d === 'string') bridgeScene = { scene: state.scene, x3d: req.x3d, sha: req.sha || null, at: new Date().toISOString() };   // what /api/bridge/* serves
    const usda = usdaBySha.get(req.sha), files = (list) => list.filter(Boolean).map(([n, b]) => ({ name: n, bytes: b.length, sha: sha(b).slice(0, 12) }));
    const u = usda ? readFileSync(usda) : null, x = Buffer.from(req.x3d || ''), rep = usda ? readFileSync(usda.replace(/\.usda$/, '.report.json')) : null;
    const P = (name, mode, list, note) => { const f = files(list); return { name, mode, files: f, hash: sha(f.map((q) => q.sha).join()).slice(0, 12), note }; };
    // the whole composed stack, under the names its sublayer paths use; hashes memoised by path and mtime (the splat layer is big)
    const stack = typeof req.x3d === 'string' ? stackFiles(sha(req.x3d), req.sha).map((l) => ({ name: l.name, role: l.role, bytes: statSync(l.path).size, sha: fileSha(l.path).slice(0, 12) })) : [];
    const S2 = (name, mode, extra, note) => { const f = [...stack, ...files(extra)]; return { name, mode, files: f, hash: sha(f.map((q) => q.sha).join()).slice(0, 12), note, root: stack[0] && stack[0].name, check: 20 }; };
    return { ok: true, packages: [
      S2('Omniverse · OmniGraph', 'file hand-off', [rep && ['usd-report.json', rep]], 'open the root layer; cloud RTX needs a spend yes (M5)'),
      S2('Isaac Sim', 'file hand-off', [], 'UsdPhysics comes in its own layer with physics scenes; PhysX schemas would be added there (M5)'),
      { ...S2('Unreal 5.6', 'bridge prototype, not run', [], 'pulls /api/bridge/manifest; nothing is pushed to Unreal unless you run remote_push.py'),
        bridge: bridgeFiles('unreal'), steps: [
          'manifest → the X3D, x3d.nVidia\'s layer, the UsdPhysics layer and the stage file, saved side by side in Saved/Blenderizer/<scene>/',
          'one UsdStageActor, root layer = the composed stage: Xforms, meshes, UsdPreviewSurface looks, lights, keyframes as time samples',
          'physics: each X3D RigidBody → the component generated for its prim; Chaos on, mass from the X3D; fixed bodies collide only',
          'drive: remote_push.py asks a running editor to load it over Remote Control (PUT 127.0.0.1:30010, ExecutePythonCommand)',
          'next: friction and restitution onto a UPhysicalMaterial; Sequencer track for the stage time; Remote Control preset for the agent\'s parameters'] },
      P('Unity 6000.2', 'spec', [], 'glTF-first via glTFast; package assembled in M4'),
      P('Cosmos', 'live with key', [], 'critique of x3d.wgpu frames every 3rd agent tick by Nemotron 3.5 Super VL, standing in: cosmos-reason2-8b answers 404 for this key; Transfer not hosted (M0)'),
      { ...P('X3D-Edit', 'bridge prototype, not run', [['scene.x3d', x]], 'X3DJSAIL is the library inside X3D-Edit; the bridge needs its jar in libs/ (not downloaded)'),
        bridge: bridgeFiles('x3d-edit'), steps: [
          'pull: the scene into an X3D-Edit workspace folder as <scene>.x3d (plus a .hub.x3d copy and the USD layers for reference)',
          'check: X3DJSAIL loads it and runs validate(); lists the RigidBodyPhysics it finds; writes the scene as X3DJSAIL Java source',
          'watch: on every save in X3D-Edit, reports what changed against the hub\'s version, DEF by DEF and field by field',
          'next: return those edits to the hub (op x3d-edit-return) and on to Blender, the way the agent\'s patches go; Schematron via X3DJSAIL\'s CommandLine'] },
    ] };
  }
}
// Public mode (a hosted Space): every visitor shares this hub, so what they can reach is an allowlist, checked at the HTTP
// edge (internal calls to op() are not gated). Allowed: viewing, building and setting the shared scene, and the witnesses
// (cached by content; a document they carry is capped at 8 MB). The NVIDIA agent and muse only on the owner's opt-in
// (they spend the owner's key). Never public: code reload, the tripwire, anything that writes client data to disk
// (tour/replay saves, ledger reactions, the x3dom census) and the local Rust loader. Shots capped at 1024 px.
// Rate: 240 commands a minute per client (a full tour sends about 50 a minute), 1500 in all.
const PUBLIC_ALLOW = new Set(['x3d', 'params', 'graph', 'build', 'set', 'shot', 'play', 'library', 'lib-source', 'splatformats', 'tour-latest', 'rust',
  'conformance', 'preflight', 'packages', 'package-check', 'usd', 'usdstage', 'usdvalidate', 'usd-render', 'roundtrip', 'mujoco', 'scenelaws',
  'usdjoints', 'tensegrity', 'agent-info', 'muse-list']);
// Demo mode (BLENDERIZER_ALLOW_AGENT=1, the owner's choice): the NVIDIA agent and the muse run on the owner's key, inside the
// hard hourly/daily caps, and what they and the page record (ledger reactions, tour and replay saves) is kept.
const PUBLIC_KEYED = new Set(['agent-tick', 'agent-critique', 'agent-validate', 'agent-verdict', 'muse-now']);
// What lands in the owner's kept data (ledger reactions, saved tours and replays) needs the owner's token: a Space secret,
// BLENDERIZER_OWNER_TOKEN, sent by the page once the owner opens it as <space-url>/#owner=<token>. Anyone else can run everything, not write it.
const OWNER_ONLY = new Set(['muse-react', 'tour-save', 'replay-save']);
const sameSecret = (a, b) => { const x = createHash('sha256').update(String(a || '')).digest(), y = createHash('sha256').update(String(b || '')).digest(); return timingSafeEqual(x, y); };
// an op this host does not offer (refused in public mode, or a tool that is not installed here): the page shows a
// "not available" row instead of treating it as a failed check
const unavailable = (msg) => Object.assign(new Error(msg), { unavailable: true });
const rate = new Map(), all = [];
// disk: past the quota only the cheap read ops answer (everything else may write cache files: exports, shots from new
// cameras, USD, MuJoCo). Measured lazily, at most every 5 s, so the count never lags by more than that.
const QUOTA = Number(process.env.BLENDERIZER_CACHE_QUOTA || 2e9), CHEAP = new Set(['params', 'graph', 'library', 'lib-source', 'splatformats', 'tour-latest', 'conformance', 'agent-info', 'muse-list']);
let cacheBytes = 0, measuredAt = 0;
const du = (d) => { let n = 0; for (const e of readdirSync(d, { withFileTypes: true })) { try { n += e.isDirectory() ? du(join(d, e.name)) : statSync(join(d, e.name)).size; } catch { /* gone */ } } return n; };
function publicGate(req, ip) {
  const owner = req._owner; delete req._owner;   // never passed on to an op
  if (!PUBLIC) return;
  const ownerOk = !!process.env.BLENDERIZER_OWNER_TOKEN && sameSecret(owner, process.env.BLENDERIZER_OWNER_TOKEN);
  if (OWNER_ONLY.has(req.op) && !ownerOk) throw unavailable(req.op + ' (saving to the kept data) is for the owner only on the public hub');
  if (Date.now() - measuredAt > 5000) { measuredAt = Date.now(); try { cacheBytes = du(CACHE); } catch { /* keep the last */ } }
  if (cacheBytes > QUOTA && !CHEAP.has(req.op)) throw new Error('the public hub\'s cache is full: only viewing is available until it restarts');
  if ('seconds' in req) req.seconds = Math.min(8, Math.max(0.5, +req.seconds || 4));
  if ('keys' in req) req.keys = Math.min(400, Math.max(2, req.keys | 0 || 97));
  const keyed = PUBLIC_KEYED.has(req.op) && process.env.BLENDERIZER_ALLOW_AGENT === '1';
  if (!PUBLIC_ALLOW.has(req.op) && !keyed && !(OWNER_ONLY.has(req.op) && ownerOk)) throw unavailable(String(req.op).slice(0, 40) + ' is not available on the public hub');
  for (const k of ['x3d', 'xml', 'text']) if (typeof req[k] === 'string' && req[k].length > 8e6) throw new Error('document too large for the public hub (8 MB)');
  if (req.op === 'shot') { req.w = Math.min(1024, Math.max(16, req.w | 0 || 256)); req.h = Math.min(1024, Math.max(16, req.h | 0 || 256)); }
  const now = Date.now(), fresh = (q) => q.filter((t) => now - t < 60000);
  while (all.length && now - all[0] >= 60000) all.shift();
  if (all.length >= 1500) throw new Error('the public hub is busy: try again in a minute');
  if (rate.size > 5000) for (const [k, q] of rate) { const f = fresh(q); if (f.length) rate.set(k, f); else rate.delete(k); }
  const q = fresh(rate.get(ip) || []);
  if (q.length >= 240) throw new Error('too many requests: 240 a minute');
  q.push(now); rate.set(ip, q); all.push(now);
}
// behind Hugging Face's proxy the client is the entry the proxy appended, the rightmost; a client can only add entries to its left
const clientOf = (q) => { const xf = String(q.headers['x-forwarded-for'] || '').split(',').map((v) => v.trim()).filter(Boolean); const ip = (PUBLIC && xf.length ? xf[xf.length - 1] : q.socket.remoteAddress) || '?'; return ip.includes(':') && !ip.startsWith('::ffff:') ? ip.split(':').slice(0, 4).join(':') + '::/64' : ip; };   // IPv6: one client per /64
async function op(req) {
  const r = await op0(req);
  if (req.op === 'x3d' && agentPatch && agentPatch.scene === state.scene && !req.raw) return { ...r, x3d: applyPatch(r.x3d, agentPatch.ops), census: { ...r.census, patched: agentPatch.ops } };
  return r;
}
async function op0(req) {
  req.drop = Number.isInteger(req.drop) && req.drop >= 0 && req.drop <= 10 ? req.drop : 0;   // only the failing control uses it: a small count
  if (req.override != null && (typeof req.override !== 'object' || Array.isArray(req.override))) throw new Error('override must be an object');
  const sh = typeof req.scale_heights === 'number' && req.scale_heights > 0.5 && req.scale_heights < 2 ? req.scale_heights : null;
  if (req.op === 'splatformats') return splatFormats();
  if (['usd', 'usdstage', 'roundtrip', 'conformance', 'packages', 'usdvalidate', 'package-check', 'preflight', 'usd-render', 'mujoco', 'scenelaws', 'usdjoints', 'tensegrity'].includes(req.op)) return usdOp(req);
  if (/^muse-/.test(req.op)) return museOp(req);
  if (/^agent-|^tripwire$|^x3dom-census$|^tour-|^replay-/.test(req.op)) return agentOp(req);
  if (req.op === 'rust') { if (!existsSync(X3D_VIEW)) throw unavailable('the x3d.wgpu native loader (x3d-view) is not built on this host'); if (typeof req.x3d !== 'string' || req.x3d.length > 64e6) throw new Error('x3d text required'); return rustCensus(req.x3d); }
  if (req.op === 'library') return { sets: LIBRARY.sets, built: LIBRARY.built, scenes: LIBRARY.scenes };
  if (req.op === 'lib-source') { if (!LIB.has(req.id)) throw new Error('not in the library: ' + req.id); const x3d = libDoc(req.id), m = LIBX.get(req.id); return { id: req.id, x3d, polish: m.polish, macro: m.macro, pieces: { before: m.before, after: m.after } }; }
  if (req.op === 'build' && LIB.has(req.scene)) {
    // a library scene: live, Blender imports the file (x3d-blender-io's importer) and every later op goes to it as usual;
    // simulated, the authored file stands in, labelled as such (no Blender render, no round trip)
    state.scene = req.scene; simParams = null; agentPatch = null; state.params = [];
    libDoc(req.scene);   // writes the expanded copy Blender's importer reads
    let imported = null; if (state.mode === 'live') imported = await call({ op: 'build', scene: req.scene }, 120000);
    emit('status', status()); return { scene: state.scene, params: [], imported, simulated: state.mode !== 'live' };
  }
  if (req.op === 'build') {
    if (!SCENES.includes(req.scene)) throw new Error('unknown scene ' + req.scene);
    state.scene = req.scene; simParams = null; agentPatch = null;
    if (state.mode === 'live') { const r = await call({ op: 'build', scene: req.scene }, 60000); state.params = r.params; }
    else state.params = baked(req.scene, 'presets').presets[0].params;
    emit('status', status()); return { scene: state.scene, params: state.params, simulated: state.mode !== 'live' };
  }
  const sid = state.scene;
  if (LIB.has(sid) && state.mode !== 'live') {   // simulated library scene: the authored file, nothing from Blender
    if (req.op === 'params') return { params: [], simulated: true };
    if (req.op === 'graph') return { nodes: [], links: [], simulated: true };
    if (req.op === 'x3d') return { x3d: libDoc(sid), census: { instances: 0, shapes: (libDoc(sid).match(/<Shape\b/g) || []).length, library: sid, authored: true }, simulated: true };
    throw new Error('simulated mode: ' + req.op + ' needs Blender for a library scene');
  }
  if (state.mode === 'live') {
    if (req.op === 'set') { const r = await call(req); state.params = (await call({ op: 'params' })).params; emit('status', status()); return r; }
    if (req.op === 'x3d') { const k = sha('x3d|' + writerKey() + '|' + sid + '|' + pkey(state.params) + '|' + req.drop + '|' + JSON.stringify(req.override || null) + '|' + sh); return cached(k, () => call({ op: 'x3d', cam: camFor(sid), drop: req.drop, override: req.override, scale_heights: sh }, 120000)); }
    if (req.op === 'shot') { const cam = req.cam || camFor(sid); const k = sha('shot|' + writerKey() + '|' + sid + '|' + pkey(state.params) + '|' + camKey(cam) + '|' + (req.w || 256)); return cached(k, () => call({ op: 'shot', cam, w: req.w || 256, h: req.h || 256 }, 60000)); }
    if (req.op === 'graph' || req.op === 'params') return call(req);
    if (req.op === 'reload' || req.op === 'play') return call(req);   // the addon re-imports scenes.py and x3dwrite.py
    throw new Error('unknown op ' + req.op);
  }
  // simulated: baked presets only, labelled as such
  const presets = baked(sid, 'presets').presets;
  const cur = simParams || presets[0];
  if (req.op === 'params') return { params: cur.params, simulated: true };
  if (req.op === 'graph') return { ...baked(sid, 'graph'), simulated: true };
  if (req.op === 'set') {
    const want = cur.params.map((q) => (q.name === req.name ? { ...q, value: req.value } : q));
    const p = presets.find((x) => x.params.every((q, i) => Math.abs(q.value - want[i].value) < 1e-3));
    if (!p) throw new Error('simulated mode: no baked preset with ' + req.name + ' = ' + req.value);
    simParams = p; state.params = p.params; emit('status', status()); return { name: req.name, value: req.value, simulated: true };
  }
  if (req.op === 'x3d') return { ...baked(sid, 'x3d-' + cur.key + (req.drop ? '-drop' + req.drop : '') + (req.override ? '-override' : '') + (sh ? '-heights' : '')), simulated: true };
  if (req.op === 'shot') return { ...baked(sid, 'shot-' + cur.key), simulated: true };
  throw new Error('unknown op ' + req.op);
}

// ---------- bake: the fallback set, from a live Blender ----------
export const PRESETS = {
  G1: [{}, { Count: 300 }, { Angle: 137.0 }, { Lift: -0.35 }, { Spread: 0.12 }],
  G2: [{}, { Turns: 6 }, { Taper: 1.0 }, { Hue: 0.3 }],
  G3: [{}, { 'Max Slope': 35 }, { Seed: 21 }, { Amplitude: 0.5 }],
  G4: [{}, { Drop: 3.0 }, { Cells: 16 }],
  G5: [{}, { Show: 1 }, { Spin: 60 }],
  G6: [{}, { Slope: 38 }, { Bounce: 0.7 }],
};
export const OVERRIDE = { G1: { Floret: [0.1, 0.3, 0.9] }, G2: { Ribbon: [0.1, 0.3, 0.9] }, G3: { Rock: [0.9, 0.1, 0.1] }, G4: { Cloth: [0.1, 0.6, 0.9] }, G5: {}, G6: { Stone: [0.9, 0.2, 0.1] } };
async function bake() {
  connect();
  for (let i = 0; i < 40 && state.mode !== 'live'; i++) await new Promise((r) => setTimeout(r, 250));
  if (state.mode !== 'live') throw new Error('no live Blender on port ' + BPORT);
  const only = arg('--scene', null);
  for (const sid of only ? [only] : SCENES) {
    await call({ op: 'build', scene: sid }, 60000); state.scene = sid;
    const dir = bakeDir(sid); mkdirSync(dir, { recursive: true });
    const defaults = (await call({ op: 'params' })).params, out = [];
    writeFileSync(join(dir, 'graph.json'), JSON.stringify(await call({ op: 'graph' })));
    for (const pre of PRESETS[sid]) {
      for (const p of defaults) await call({ op: 'set', name: p.name, value: pre[p.name] ?? p.value });
      const params = (await call({ op: 'params' })).params, key = pkey(params).slice(0, 12), save = (n, v) => writeFileSync(join(dir, `x3d-${key}${n}.json`), JSON.stringify({ x3d: v.x3d, census: v.census }));
      save('', await call({ op: 'x3d', cam: camFor(sid) }, 120000));
      if (!Object.keys(pre).length) {   // the failing controls' documents, for the default preset
        save('-drop1', await call({ op: 'x3d', cam: camFor(sid), drop: 1 }, 120000));
        save('-override', await call({ op: 'x3d', cam: camFor(sid), override: OVERRIDE[sid] }, 120000));
        if (sid === 'G3') save('-heights', await call({ op: 'x3d', cam: DEFAULT_CAM, scale_heights: 1.05 }, 120000));
      }
      const s = await call({ op: 'shot', cam: camFor(sid), w: 256, h: 256 }, 60000); writeFileSync(join(dir, `shot-${key}.json`), JSON.stringify({ png: s.png, cam: camFor(sid) }));
      out.push({ key, params, set: pre }); console.log('baked', sid, key, JSON.stringify(pre));
    }
    for (const p of defaults) await call({ op: 'set', name: p.name, value: p.value });
    writeFileSync(join(dir, 'presets.json'), JSON.stringify({ presets: out, blender: state.version, cam: camFor(sid), when: new Date().toISOString() }));
  }
  await call({ op: 'build', scene: 'G1' }, 60000);
  console.log('bake done'); process.exit(0);
}

// ---------- the live agent (SPEC §9): snapshot -> ask -> validate -> apply; the page re-grades and reports back ----------
const TITLES = { G12: 'gyroid lattice (Volume Cube → Volume to Mesh)', G13: "seashell (Raup's model)", G14: 'torus knot (p, q)', G15: 'Chladni plate (sand gathers on the nodal lines)', G16: 'ripple tank (two-source interference)', G17: 'Lorenz attractor (Repeat Zone, RK2)', G18: 'Klein bottle (figure-8 immersion)', G19: 'tesseract (turning in 4D, projected)', G20: 'Fuller: geodesic truss + six-strut tensegrity', G21: 'harmonograph (four damped pendulums)', G22: 'supershape (Gielis superformula)', G23: 'orbital (spherical harmonic Y₄ᵐ)', G1: 'phyllotaxis bloom', G2: 'spiral ribbon', G3: 'terrain + slope scatter', G4: 'drape (simulation zone)', G5: 'captured splats (Niantic SPZ samples)', G10: 'Pantheon interior (World Labs Marble splats)', G11: 'captured + procedural: a geometry-node bloom inside the Pantheon', G6: 'rockfall (Bullet rigid bodies)' };
let lastVerdicts = [];
let agentPatch = null;   // { scene, ops }: the agent's x3d_patch, applied to every export of that scene until it is rebuilt
async function applyChanges(changes, patch = []) {
  if (patch.length) { agentPatch = { scene: state.scene, ops: [...(agentPatch && agentPatch.scene === state.scene ? agentPatch.ops.filter((o) => !patch.some((p) => p.node === o.node && p.field === o.field)) : []), ...patch] }; emit('status', status()); }
  if (!changes.length) return;
  if (state.mode === 'live') { for (const c of changes) await op({ op: 'set', name: c.name, value: c.value }); return; }
  const presets = baked(state.scene, 'presets').presets, cur = (simParams || presets[0]).params;
  const want = cur.map((q) => changes.find((c) => c.name === q.name)?.value ?? q.value), p = presets.find((x) => x.params.every((q, i) => Math.abs(q.value - want[i]) < 1e-3));
  if (!p) throw new Error('simulated mode: no baked preset for that change');
  simParams = p; state.params = p.params; emit('status', status());
}
const agent = makeAgent({
  root: ROOT, cacheDir: CACHE, apply: applyChanges,
  snapshot: async () => {
    const sim = state.mode !== 'live', presets = sim ? baked(state.scene, 'presets').presets : null, params = sim ? (simParams || presets[0]).params : state.params;
    const doc = (await op({ op: 'x3d' })).x3d, behaviour = [...doc.matchAll(/<(TimeSensor|\w+Interpolator) DEF="([^"]+)"/g)].map((m) => ({ type: m[1], def: m[2] }));
    return { scene: state.scene, title: TITLES[state.scene], sha: sha(state.scene + '|' + pkey(params) + '|' + JSON.stringify(agentPatch)), params, presets, verdicts: lastVerdicts, behaviour };
  },
});
// ---------- the muse (tile J) and x3d.accret: ideas, two or three an hour, persisted and accreting (hub/muse.mjs) ----------
const muse = makeMuse({ root: ROOT, dataDir: DATA, cacheDir: CACHE, emit, watching: () => clients.size > 0 && (!PUBLIC || process.env.BLENDERIZER_ALLOW_AGENT === '1'),   // public hub: the muse spends the owner's key only on opt-in
  snapshot: async () => ({ scene: state.scene, title: TITLES[state.scene] || state.scene, mode: state.mode, verdicts: lastVerdicts }) });
async function museOp(req) {
  if (req.op === 'muse-list') return muse.list();
  if (req.op === 'muse-now') return { turn: await muse.now() };
  if (req.op === 'muse-react') return { reaction: muse.react(String(req.id || ''), String(req.verdict || ''), req.note) };
  throw new Error('unknown muse op');
}
async function agentOp(req) {
  const curParams = () => (state.mode === 'live' ? state.params : (simParams || baked(state.scene, 'presets').presets[0]).params);
  if (req.op === 'agent-info') return agent.info(state.scene, curParams());
  if (req.op === 'agent-tick' && LIB.has(state.scene)) return { tick: { skipped: 'library scene: no geometry-node inputs to tune', when: Date.now(), scene: state.scene } };
  if (req.op === 'agent-tick') { const r = await agent.tick({ escalate: !!req.escalate }); emit('agent', r); return { tick: r }; }
  if (req.op === 'agent-validate') { const params = state.mode === 'live' ? state.params : (simParams || baked(state.scene, 'presets').presets[0]).params; return { result: agent.validate(String(req.text || '').slice(0, 20000), params, { cooling: agent.steer(state.scene, params).cooling }) }; }
  if (req.op === 'agent-critique') { const r = await agent.critique(req); emit('agent', r); return { critique: r }; }
  if (req.op === 'agent-verdict') { if (!Array.isArray(req.rows) || req.rows.length > 40) throw new Error('rows'); lastVerdicts = req.rows.filter((x) => Array.isArray(x) && x.length === 2).map(([a, b]) => [String(a).slice(0, 60), String(b).slice(0, 30)]); if (Number.isInteger(req.tick)) agent.verdict(req.tick, lastVerdicts); return {}; }
  if (req.op === 'tripwire') return tripwire();
  if (req.op === 'x3dom-census') return x3domCensus(req);
  if (req.op === 'tour-save') {   // the page's scene x witness matrix; kept as latest and as a dated copy
    const t = req.tour, lib = t && t.kind === 'library'; if (!t || !Array.isArray(t.scenes) || t.scenes.length > (lib ? LIB.size : SCENES.length)) throw new Error('tour');
    if (lib) { const txt = JSON.stringify(t); if (txt.length > 8e6) throw new Error('sweep too large'); writeFileSync(join(CACHE, 'library-latest.json'), txt); mkdirSync(join(CACHE, 'tours'), { recursive: true }); writeFileSync(join(CACHE, 'tours', `library-${new Date(t.started).toISOString().replace(/[:.]/g, '-')}.json`), txt); return { saved: 'cache/library-latest.json' }; }
    const txt = JSON.stringify(t); if (txt.length > 2e6) throw new Error('tour too large');
    mkdirSync(join(CACHE, 'tours'), { recursive: true }); writeFileSync(join(CACHE, 'tour-latest.json'), txt); const rd = join(CACHE, 'replay', String(Math.floor(t.started))); if (existsSync(rd)) writeFileSync(join(rd, 'tour.json'), txt);
    writeFileSync(join(CACHE, 'tours', `tour-${new Date(t.started).toISOString().replace(/[:.]/g, '-')}.json`), txt); return { saved: 'cache/tour-latest.json' };
  }
  if (req.op === 'replay-save') {   // one scene of a tour, for the static replay: the exported X3D and Blender's own shot
    if (!(SCENES.includes(req.scene) || req.scene === 'G5-Raccoons') || !Number.isFinite(req.stamp) || typeof req.x3d !== 'string' || req.x3d.length > 64e6 || typeof req.shot !== 'string' || req.shot.length > 4e6) throw new Error('replay');
    const dir = join(CACHE, 'replay', String(Math.floor(req.stamp))); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, req.scene + '.x3d'), req.x3d); writeFileSync(join(dir, req.scene + '-shot.png'), Buffer.from(req.shot, 'base64')); return { saved: dir.slice(ROOT.length + 1) };
  }
  if (req.op === 'tour-latest' && req.kind === 'library') { try { return { tour: JSON.parse(readFileSync(join(CACHE, 'library-latest.json'), 'utf8')) }; } catch { return { tour: null }; } }
  if (req.op === 'tour-latest') { try { return { tour: JSON.parse(readFileSync(join(CACHE, 'tour-latest.json'), 'utf8')) }; } catch { return { tour: null }; } }
  throw new Error('unknown op ' + req.op);
}
/** The x3dom bring-up-to-date census (SPEC §4): per scene, what x3dom 1.8.3 does not know, ranked into a short patch list. */
function x3domCensus({ scene, census, version }) {
  if (!SCENES.includes(scene) || !census || typeof census.nodes !== 'object' || typeof census.unknownFields !== 'object') throw new Error('census');
  const f = join(CACHE, 'x3dom-census.json'); let all = {}; try { all = JSON.parse(readFileSync(f, 'utf8')); } catch { /* first */ }
  all.scenes = { ...(all.scenes || {}), [scene]: { when: new Date().toISOString(), version: String(version).slice(0, 20), nodes: census.nodes, unknownFields: census.unknownFields } };
  const rank = new Map(), bump = (k, kind, n, prio) => { const r = rank.get(k) || { item: k, kind, uses: 0, scenes: [], priority: prio || null }; r.uses += n; if (!r.scenes.includes(this_scene)) r.scenes.push(this_scene); rank.set(k, r); };
  let this_scene;
  for (const [sid, c] of Object.entries(all.scenes)) { this_scene = sid; for (const [k, v] of Object.entries(c.nodes)) if (!v.known) bump(k, 'node', v.count, v.priority); for (const [k, n] of Object.entries(c.unknownFields)) bump(k, 'field', n); }
  const order = { 'X3D 4.0 PBR': 0, 'HAnim 2': 1, Sound: 2 };
  all.patchList = [...rank.values()].sort((a, b) => (order[a.priority] ?? 9) - (order[b.priority] ?? 9) || (a.kind === 'node' ? 0 : 1) - (b.kind === 'node' ? 0 : 1) || b.uses - a.uses).slice(0, 20);
  all.note = 'x3dom 1.8.3 from npm, not the hagopjay 1.8.4-dev fork; fields = attributes in the document that the x3dom node does not declare (_vf/_cf).';
  writeFileSync(f, JSON.stringify(all, null, 1)); return { saved: 'cache/x3dom-census.json', patchList: all.patchList };
}
/** Witness 8: no key-shaped string in any tracked byte, and the hook blocks a planted fake key (its failing control). */
function tripwire() {
  const run = (cmd, args, opts = {}) => new Promise((ok) => execFile(cmd, args, { cwd: ROOT, timeout: 60000, ...opts }, (err, out, errout) => ok({ code: err ? (err.code ?? 1) : 0, out: String(out), err: String(errout) })));
  return (async () => {
    const tracked = await run('git', ['grep', '-I', '-c', '-E', 'nvapi-[A-Za-z0-9_-]{20,}']);
    const hook = await run('git', ['config', '--get', 'core.hooksPath']);
    const ctl = await run('bash', [join(ROOT, 'tools', 'tripwire-control.sh')]);
    const m = (ctl.out.match(/^CONTROL (.*)$/m) || [])[1];
    return { trackedHits: tracked.code === 0 ? tracked.out.trim().split('\n') : [], hooksPath: hook.out.trim() || null, control: m ? JSON.parse(m) : { error: (ctl.err || ctl.out).trim().split('\n').slice(-3).join(' ') } };
  })();
}

// ---------- http ----------
const TYPES = { '.json': 'application/json', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png' };
function serve() {
  http.createServer(async (q, r) => {
    const url = new URL(q.url, 'http://x'), p = url.pathname;
    if (!PUBLIC && ![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(q.headers.host)) { r.writeHead(403); return r.end('host not allowed'); }   // DNS rebinding: on a workstation only. A hosted Space is reached under its own name, and holds nothing local to rebind to.
      // cross-site requests: any other page in the browser could POST a "simple" request here (no preflight) and change
      // scene inputs or fire the agent on the key's budget. Browsers always send Origin on such requests; tools (curl) send none.
      // A hosted Space (BLENDERIZER_PUBLIC=1) is reached through its own https origin: there, a page from the same host is
      // allowed. Not on a workstation, where matching Host would let a DNS-rebinding page in.
      const sameHost = PUBLIC && (() => { try { return new URL(q.headers.origin).host === q.headers.host; } catch { return false; } })();
      if (q.headers.origin && !sameHost && ![`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`].includes(q.headers.origin)) { r.writeHead(403); return r.end('cross-origin request refused'); }
    const send = (code, body, type = 'application/json') => { r.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); r.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    try {
      if (p === '/api/events') {
        r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        clients.add(r); r.write(`event: status\ndata: ${JSON.stringify(status())}\n\n`); q.on('close', () => clients.delete(r)); return;
      }
      if (p === '/api/status') return send(200, { ...status(), cam: camFor(state.scene) });
      if (p === '/api/bridge/manifest') return send(200, bridgeManifest());
      if (p === '/api/bridge/scene.x3d') { if (!bridgeScene) return send(404, 'no scene yet', 'text/plain'); r.writeHead(200, { 'content-type': 'model/x3d+xml; charset=utf-8' }); return r.end(bridgeScene.x3d); }
      if (p.startsWith('/api/usdlayer/')) { const n = p.slice(14); if (!/^[0-9a-f]{64}(\.corrupt)?\.(stage\.usda|physics\.usda|splats\.usdc|twin\.usda|teg\.usda)$/.test(n) || !existsSync(join(CACHE, 'usd', n))) return send(404, 'unknown', 'text/plain'); r.writeHead(200, { 'content-type': n.endsWith('.usdc') ? 'application/octet-stream' : 'text/plain; charset=utf-8' }); return r.end(readFileSync(join(CACHE, 'usd', n))); }
      if (p.startsWith('/api/storm/')) { const m = p.match(/^\/api\/storm\/([0-9a-f]{64})\/(storm-(?:three-quarter|front|top|motion)\.png)$/); if (!m || !existsSync(join(CACHE, 'storm', m[1], m[2]))) return send(404, 'unknown', 'text/plain'); r.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600' }); return r.end(readFileSync(join(CACHE, 'storm', m[1], m[2]))); }
      if (p.startsWith('/api/mjcf27/')) { const n = p.slice(12); if (!/^[0-9a-f]{64}$/.test(n) || !existsSync(join(CACHE, 'teg', n + '.xml'))) return send(404, 'unknown', 'text/plain'); r.writeHead(200, { 'content-type': 'text/xml; charset=utf-8', 'content-disposition': 'inline; filename="tensegrity.mjcf.xml"' }); return r.end(readFileSync(join(CACHE, 'teg', n + '.xml'))); }
      if (p.startsWith('/api/mjcf25/')) { const n = p.slice(12); if (!/^[0-9a-f]{64}$/.test(n) || !existsSync(join(CACHE, 'scenelaws', n + '.xml'))) return send(404, 'unknown', 'text/plain'); r.writeHead(200, { 'content-type': 'text/xml; charset=utf-8', 'content-disposition': 'inline; filename="pendulums.mjcf.xml"' }); return r.end(readFileSync(join(CACHE, 'scenelaws', n + '.xml'))); }
      if (p.startsWith('/api/mjcf/')) { const n = p.slice(10); if (!/^[0-9a-f]{64}$/.test(n) || !existsSync(join(CACHE, 'mujoco', n + '.xml'))) return send(404, 'unknown', 'text/plain'); r.writeHead(200, { 'content-type': 'text/xml; charset=utf-8', 'content-disposition': 'inline; filename="scene.mjcf.xml"' }); return r.end(readFileSync(join(CACHE, 'mujoco', n + '.xml'))); }
      if (p.startsWith('/api/usda/')) { const f = usdaBySha.get(p.slice(10)); if (!f) return send(404, 'unknown', 'text/plain'); r.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'inline; filename="scene.usda"' }); return r.end(readFileSync(f)); }
      if (p === '/api/cmd' && q.method === 'POST') {
        let body = ''; for await (const c of q) body += c;
        try { const req = JSON.parse(body); publicGate(req, clientOf(q)); return send(200, { ok: true, ...(await op(req)) }); } catch (e) { return send(200, { ok: false, error: e.message, mode: state.mode, ...(e.unavailable ? { unavailable: true } : {}) }); }
      }
      if (TEST && p === '/api/test/freeze') { state.frozen = url.searchParams.get('on') !== '0'; emit('status', status()); return send(200, { frozen: state.frozen }); }
      if (p.startsWith('/splat/')) {   // G5's SPZ captures, by allow-listed name only (no paths from the request reach the disk)
        const n = p.slice(7), f = SPZ_FILES[n]; if (!f || !existsSync(f)) return send(404, 'no such capture', 'text/plain');
        r.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'max-age=3600' }); return r.end(readFileSync(f));
      }
      if (p.startsWith('/lib/')) { const n = p.slice(5); if (!LIBS[n]) return send(404, 'no'); return send(200, lib(n), TYPES[extname(n)] || 'text/plain'); }
      const f = join(ROOT, 'page', p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
      if (!f.startsWith(join(ROOT, 'page')) || !existsSync(f)) return send(404, 'not found', 'text/plain');
      return send(200, readFileSync(f), TYPES[extname(f)] || 'application/octet-stream');
    } catch (e) { send(500, { ok: false, error: e.message }); }
  }).listen(PORT, HOST, () => console.log(`hub on http://${HOST}:${PORT}${TEST ? ' (test routes on)' : ''}${PUBLIC ? ' (public: same-origin pages allowed)' : ''}`));
  connect();
}

process.on('uncaughtException', (e) => console.log('uncaught (hub stays up):', e.stack || e));
if (process.argv.includes('--bake')) bake().catch((e) => { console.error(e.message); process.exit(1); });
else serve();
