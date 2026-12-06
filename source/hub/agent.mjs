// The live agent (SPEC §9) and the Cosmos critique (§7.1), hub side.
// The key is read here, from config.local.json (gitignored) or NVIDIA_API_KEY, and stays in this process: the page never
// receives it (stricter than a key-bearing dist-local/ build; the hub must relay anyway, the API sends no CORS header).
// Without a key the agent is SCRIPTED (a deterministic walk over the scene's inputs), and says so; nothing is faked as model output.
import { readFileSync, existsSync, appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const API = 'https://integrate.api.nvidia.com/v1/chat/completions';
// cosmos-reason2-8b is listed for this key but answers 404 "function not found for account" (2026-12-04); the user chose
// Nemotron 3.5 Super VL as a labelled stand-in. Setting critic back in config.local.json restores Cosmos once it is callable.
const DEFAULTS = { model: 'nvidia/nemotron-3.5-lightning-30b-a3b', escalate: 'nvidia/nemotron-3-ultra-550b-a55b', critic: 'nvidia/nemotron-3.5-super-vl-120b-a12b', critic_stands_in_for: 'nvidia/cosmos-reason2-8b', per_hour: 12, per_day: 300, cosmos_every: 3, min_gap_s: 55 };
export const KEY_RE = /nvapi-[A-Za-z0-9_-]{20,}/;

export function loadConfig(root) {
  const f = join(root, 'config.local.json');
  let c = {};
  if (existsSync(f)) { try { c = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { console.log('config.local.json unreadable:', e.message); } }
  // a hosted copy has no config file: the same JSON comes in one secret (BLENDERIZER_CONFIG), the key alone in NVIDIA_API_KEY
  else if (process.env.BLENDERIZER_CONFIG) { try { c = JSON.parse(process.env.BLENDERIZER_CONFIG); } catch (e) { console.log('BLENDERIZER_CONFIG is not valid JSON'); } }
  const key = (typeof c.nvidia_key === 'string' && c.nvidia_key.trim()) || process.env.NVIDIA_API_KEY || null;
  const cfg = { ...DEFAULTS, ...Object.fromEntries(Object.entries(c).filter(([k]) => k in DEFAULTS)) };
  return {
    cfg, key,
    public: { ...cfg, keySource: key ? (c.nvidia_key ? 'config.local.json' : 'env NVIDIA_API_KEY') : null, keyShown: key ? 'nvapi-••••' + key.slice(-4) : null, mode: key ? 'live model' : 'SCRIPTED (no key)' },
  };
}

// ---------- budget: hard caps per hour and per day, persisted so a restart does not reset them ----------
export function budget(cacheDir, cfg) {
  const f = join(cacheDir, 'agent-budget.json');
  const read = () => { try { return JSON.parse(readFileSync(f, 'utf8')).calls || []; } catch { return []; } };
  const counts = (calls = read()) => { const now = Date.now(); return { hour: calls.filter((t) => now - t < 3600e3).length, day: calls.filter((t) => now - t < 86400e3).length, perHour: cfg.per_hour, perDay: cfg.per_day, last: calls.at(-1) || 0 }; };
  return {
    counts,
    take() { const calls = read().filter((t) => Date.now() - t < 86400e3), c = counts(calls); if (c.hour >= cfg.per_hour) return { ok: false, why: `hourly cap ${cfg.per_hour} reached` }; if (c.day >= cfg.per_day) return { ok: false, why: `daily cap ${cfg.per_day} reached` }; calls.push(Date.now()); mkdirSync(cacheDir, { recursive: true }); writeFileSync(f, JSON.stringify({ calls })); return { ok: true, ...counts(calls) }; },
  };
}

// ---------- witness 7: the reply schema. Pure; the failing control feeds it malformed replies ----------
/** Strict: one JSON object (a ```json fence is tolerated), keys exactly {set, why}; 1-3 changes, each a known input with a
 *  finite number. Out-of-range values are clamped and the clamp is reported; integer inputs are rounded. */
export const PATCH_FIELDS = { TimeSensor: { cycleInterval: [0.5, 30], loop: 'bool' }, Interpolator: { keyWarp: [0.25, 4] } };
/** x3d_patch: 1-3 edits to the exported document's behaviour, whitelisted (PATCH_FIELDS); `behaviour` = [{def, type}] in it. */
function patchOps(list, behaviour, errors) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 3) { errors.push('x3d_patch must hold 1 to 3 edits'); return []; }
  const ops = [];
  for (const [i, e] of list.entries()) {
    if (!e || typeof e !== 'object' || Object.keys(e).some((k) => !['node', 'field', 'value'].includes(k))) { errors.push(`x3d_patch[${i}] must be {node, field, value}`); continue; }
    const b = behaviour.find((x) => x.def === e.node); if (!b) { errors.push(`x3d_patch[${i}].node "${String(e.node).slice(0, 40)}" is not a TimeSensor or interpolator of this document`); continue; }
    const kind = b.type === 'TimeSensor' ? 'TimeSensor' : /Interpolator$/.test(b.type) ? 'Interpolator' : null, rule = kind && PATCH_FIELDS[kind][e.field];
    if (!rule) { errors.push(`x3d_patch[${i}]: ${b.type}.${String(e.field).slice(0, 30)} is not patchable (allowed: ${kind ? Object.keys(PATCH_FIELDS[kind]).join(', ') : 'none'})`); continue; }
    if (rule === 'bool') { if (typeof e.value !== 'boolean') { errors.push(`x3d_patch[${i}].value must be true or false`); continue; } ops.push({ node: e.node, type: b.type, field: e.field, value: e.value, clamped: false }); continue; }
    if (typeof e.value !== 'number' || !Number.isFinite(e.value)) { errors.push(`x3d_patch[${i}].value must be a finite number`); continue; }
    const v = Math.min(rule[1], Math.max(rule[0], e.value)); ops.push({ node: e.node, type: b.type, field: e.field, value: v, asked: e.value, clamped: v !== e.value });
  }
  return ops;
}

/** Apply validated patch ops to an X3D document (string edits on the exporter's output). */
export function applyPatch(xml, ops) {
  let out = xml;
  for (const o of ops) {
    if (o.field === 'cycleInterval' || o.field === 'loop') {
      out = out.replace(new RegExp(`<TimeSensor DEF="${o.node}"([^>]*?)\\/>`), (m, attrs) => { const a = attrs.replace(new RegExp(`\\s${o.field}="[^"]*"`), ''); return `<TimeSensor DEF="${o.node}"${a} ${o.field}="${o.value}"/>`; });
    } else if (o.field === 'keyWarp') {
      out = out.replace(new RegExp(`(<\\w+Interpolator DEF="${o.node}" key=")([^"]*)"`), (m, head, key) => head + key.trim().split(/\s+/).map((k) => +(Number(k) ** o.value).toFixed(6)).join(' ') + '"');
    }
  }
  return out;
}

export function validate(text, params, { presets = null, behaviour = [], cooling = [] } = {}) {
  const errors = [], body = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let o; try { o = JSON.parse(body); } catch { return { ok: false, errors: ['not a single JSON object'] }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, errors: ['not a JSON object'] };
  const extra = Object.keys(o).filter((k) => !['set', 'why', 'x3d_patch'].includes(k)); if (extra.length) errors.push('unexpected keys: ' + extra.join(', '));
  if (typeof o.why !== 'string' || !o.why.trim() || o.why.length > 400) errors.push('why must be a non-empty string of at most 400 characters');
  if (o.set === undefined && o.x3d_patch === undefined) errors.push('need set or x3d_patch');
  if (o.set !== undefined && (!Array.isArray(o.set) || o.set.length < 1 || o.set.length > 3)) errors.push('set must hold 1 to 3 changes');
  const patch = o.x3d_patch !== undefined ? patchOps(o.x3d_patch, behaviour, errors) : [];
  const changes = [];
  for (const [i, s] of (Array.isArray(o.set) ? o.set : []).entries()) {
    const p = s && params.find((q) => q.name === s.path);
    if (!s || typeof s !== 'object' || Object.keys(s).some((k) => !['path', 'value'].includes(k))) { errors.push(`set[${i}] must be {path, value}`); continue; }
    if (!p) { errors.push(`set[${i}].path "${String(s.path).slice(0, 40)}" is not an input of this scene`); continue; }
    if (typeof s.value !== 'number' || !Number.isFinite(s.value)) { errors.push(`set[${i}].value must be a finite number`); continue; }
    let v = Math.min(p.max, Math.max(p.min, s.value)); if (/Int/.test(p.type)) v = Math.round(v);
    changes.push({ name: p.name, asked: s.value, value: v, clamped: v !== s.value, was: p.value });
  }
  if (new Set(changes.map((c) => c.name)).size !== changes.length) errors.push('an input is set twice');
  // Variety is enforced, not just asked for: the first live hour changed Count in 7 of 9 ticks. An input changed in either of
  // the last two ticks on this scene is cooling down; a reply that changes it is refused like any other bad reply.
  for (const c of changes) if (cooling.includes(c.name) && Math.abs(c.value - c.was) > 1e-6) errors.push(`${c.name} is cooling down (you changed it in one of your last two turns): choose another input`);
  // A tick must change something: the first live G6 run asked Count 30 -> 30 (already at its maximum), which applied nothing and read as AGREE.
  if (!errors.length && changes.length && !patch.length && changes.every((c) => Math.abs(c.value - c.was) < 1e-6)) errors.push('no change: every value already holds' + (changes.some((c) => c.clamped) ? ' (after clamping to the range)' : ''));
  if (!errors.length && presets && changes.length) {   // simulated mode: Blender is not there, so only a baked preset can be shown
    const want = params.map((q) => changes.find((c) => c.name === q.name)?.value ?? q.value);
    const hit = presets.find((pr) => pr.params.every((q, i) => Math.abs(q.value - want[i]) < 1e-3));
    if (!hit) errors.push('simulated mode: no baked preset matches; choose one of the listed presets');
  }
  return errors.length ? { ok: false, errors } : { ok: true, changes, patch, why: o.why.trim() };
}

// ---------- the ask ----------
/** What the model is steered by on this scene: inputs cooling down, the one left alone longest, and a one-sided streak. */
export function steer(history, scene, params) {
  const mine = history.filter((h) => h.scene === scene && h.changes && h.changes.length);
  const cooling = [...new Set(mine.slice(-2).flatMap((h) => h.changes.map((c) => c.name)))];
  const last = (name) => { for (let i = mine.length - 1; i >= 0; i--) if (mine[i].changes.some((c) => c.name === name)) return i; return -1; };
  const free = params.filter((p) => !cooling.includes(p.name));
  const suggest = free.length ? free.reduce((a, b) => (last(b.name) < last(a.name) ? b : a)).name : null;
  const dirs = mine.slice(-3).flatMap((h) => h.changes.map((c) => Math.sign(c.value - c.was))).filter(Boolean);
  const streak = dirs.length >= 3 && dirs.every((d) => d === dirs[0]) ? (dirs[0] > 0 ? 'increased' : 'decreased') : null;
  const recent = mine.slice(-3).map((h) => h.changes.map((c) => `${c.name} ${+c.was.toFixed(3)}→${+c.value.toFixed(3)}`).join(', ') + (h.patch && h.patch.length ? ' + x3d_patch' : ''));
  return { cooling, suggest, streak, recent };
}
function prompt(snap) {
  const inputs = snap.params.map((p) => `- ${p.name}: ${+p.value.toFixed(4)} (range ${+p.min.toFixed(4)} to ${+p.max.toFixed(4)}${/Int/.test(p.type) ? ', integer' : ''})`).join('\n');
  const presets = snap.presets ? '\nBlender is not connected, so only these baked presets can be shown; your change must land exactly on one of them:\n' + snap.presets.map((pr) => '- ' + (Object.entries(pr.set).map(([k, v]) => `${k}=${v}`).join(', ') || 'defaults')).join('\n') : '';
  return [
    { role: 'system', content: 'You steer a Blender geometry-node scene that is exported to X3D and drawn by four engines while a referee checks that they agree. Each turn you make ONE small, interesting change that stresses the chain. Reply with a single JSON object and nothing else: {"set":[{"path":"<input name>","value":<number>}],"why":"<one sentence>"}. 1 to 3 entries in set. Use only the input names given. Rules: never change an input listed as cooling down (such a reply is refused); vary what you touch across turns, and decreasing a value, choosing a value in the middle of its range, or changing a seed are as useful as making things bigger; an input already at the end of its range cannot move further that way. Say in why what you expect the referee to see.' },
    { role: 'user', content: `Scene ${snap.scene} (${snap.title}), document sha ${snap.sha.slice(0, 12)}.\nInputs:\n${inputs}${presets}${snap.behaviour.length ? `\nYou may instead (or also) retime the exported behaviour with "x3d_patch":[{"node":"<DEF>","field":"<field>","value":<v>}]. Nodes: ${snap.behaviour.map((b) => `${b.def} (${b.type})`).join(', ')}. Fields: TimeSensor.cycleInterval (0.5-30 s), TimeSensor.loop (true/false), <any>Interpolator.keyWarp (0.25-4: each key k becomes k^value).` : ''}\nLast referee verdicts: ${snap.verdicts.length ? snap.verdicts.map(([n, v]) => `${n}: ${v}`).join('; ') : 'none yet'}.\nYour last changes on this scene: ${snap.steer.recent.length ? snap.steer.recent.join(' | ') : 'none'}.\nCooling down (do not change): ${snap.steer.cooling.length ? snap.steer.cooling.join(', ') : 'none'}.${snap.steer.suggest ? `\nSuggested this turn: ${snap.steer.suggest} (the input left alone longest); another non-cooling input is fine if you say why.` : ''}${snap.steer.streak ? `\nYour last changes all ${snap.steer.streak} a value: go the other way, or change something else.` : ''}` },
  ];
}
// Nemotron reasons before answering unless told not to; the first live tick spent all 300 tokens reasoning and replied with nothing.
// The prompt prefix /no_think did not stop it; chat_template_kwargs did (NVIDIA API usage.reasoning_tokens 300 -> 0, 2026-12-04).
export async function chat(key, model, messages, max_tokens = 300, { think = false, temperature = 0.4 } = {}) {
  const body = { model, messages, temperature, max_tokens, ...(think ? {} : { chat_template_kwargs: { enable_thinking: false } }) };
  const t0 = Date.now(), r = await fetch(API, { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(90000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${model} answered HTTP ${r.status}: ${String(j.detail || j.error?.message || j.title || '').slice(0, 200)}`);
  const m = j.choices?.[0]?.message || {};
  return { text: m.content || '', reasoning: m.reasoning_content ? String(m.reasoning_content).slice(0, 600) : null, ms: Date.now() - t0, usage: j.usage || null, model };
}
/** Without a key: a deterministic walk. Live Blender: nudge one input by 10% of its range; simulated: the next baked preset. */
function scripted(snap, n) {
  if (snap.behaviour.length && n % 2 === 0) {
    const ci = snap.behaviour.find((b) => /Interpolator$/.test(b.type)), ts = snap.behaviour.find((b) => b.type === 'TimeSensor');
    const p = n % 4 === 0 && ci ? { node: ci.def, field: 'keyWarp', value: [0.5, 2, 0.7, 1.5][(n / 4) % 4] } : { node: ts.def, field: 'cycleInterval', value: [3, 6, 2, 8][(n / 2) % 4] };
    return { text: JSON.stringify({ x3d_patch: [p], why: `scripted: ${p.node}.${p.field} = ${p.value}` }), model: 'scripted', ms: 0 };
  }
  if (snap.presets) { const pr = snap.presets[(n % (snap.presets.length - 1)) + 1] || snap.presets[0], set = Object.keys(pr.set).length ? pr.set : Object.fromEntries(snap.params.slice(0, 1).map((p) => [p.name, p.value])); return { text: JSON.stringify({ set: Object.entries(set).map(([path, value]) => ({ path, value })), why: 'scripted: next baked preset' }), model: 'scripted', ms: 0 }; }
  const p = snap.params[n % snap.params.length], step = (p.max - p.min) * 0.1 * (n % 2 ? -1 : 1);
  let v = p.value + step; if (v > p.max || v < p.min) v = p.value - step;
  return { text: JSON.stringify({ set: [{ path: p.name, value: /Int/.test(p.type) ? Math.round(v) : +v.toFixed(4) }], why: `scripted: ${p.name} ${step > 0 ? 'up' : 'down'} 10% of its range` }), model: 'scripted', ms: 0 };
}

export function makeAgent({ root, cacheDir, apply, snapshot }) {
  const log = join(cacheDir, 'agent-log.jsonl'), sha = (s) => createHash('sha256').update(s).digest('hex');
  let n = 0, busy = false, lastTick = 0; const history = [];
  try {   // a restarted hub keeps the model's recent history (cooling-down needs it): the last 30 applied ticks from the log
    for (const l of readFileSync(log, 'utf8').split('\n').slice(-400)) { if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
      if (r.id && r.valid && Array.isArray(r.changes)) history.push({ id: r.id, scene: r.scene, why: r.why, changes: r.changes, patch: r.patch || [] }); }
    history.splice(0, Math.max(0, history.length - 30));
  } catch { /* no log yet */ }
  const conf = () => loadConfig(root);
  const write = (rec) => { mkdirSync(cacheDir, { recursive: true }); appendFileSync(log, JSON.stringify(rec) + '\n'); };
  return {
    info(scene, params) { const { cfg, public: pub } = conf(); return { ...pub, budget: budget(cacheDir, cfg).counts(), ticks: n, history: history.slice(-3), steer: scene && params ? steer(history, scene, params) : null }; },
    steer: (scene, params) => steer(history, scene, params),
    async tick({ escalate = false } = {}) {
      if (busy) throw new Error('a tick is already running');
      const { cfg, key } = conf(), b = budget(cacheDir, cfg), c = b.counts();
      if (Date.now() - Math.max(c.last, lastTick) < cfg.min_gap_s * 1000) throw new Error(`rate limit: one tick per ${cfg.min_gap_s} s`);
      busy = true; lastTick = Date.now();
      try {
        const base = await snapshot(), snap = { ...base, history: history.slice(-3), steer: steer(history, base.scene, base.params) }, id = ++n, rec = { id, when: new Date().toISOString(), scene: snap.scene, sha: snap.sha, mode: snap.presets ? 'simulated' : 'live' };
        let reply;
        if (key) { const t = b.take(); if (!t.ok) { rec.skipped = t.why; write(rec); return rec; } reply = await chat(key, escalate ? cfg.escalate : cfg.model, prompt(snap), 300, { think: !!cfg.think }); }
        else reply = scripted(snap, id);
        rec.model = reply.model; rec.ms = reply.ms; rec.reply = reply.text.slice(0, 2000); rec.reasoning = reply.reasoning || undefined; rec.usage = reply.usage || undefined;
        const v = validate(reply.text, snap.params, { presets: snap.presets, behaviour: snap.behaviour, cooling: snap.steer.cooling }); rec.steer = { cooling: snap.steer.cooling, suggest: snap.steer.suggest, streak: snap.steer.streak }; rec.valid = v.ok; rec.errors = v.errors; rec.changes = v.changes; rec.why = v.why;
        if (v.ok) { await apply(v.changes, v.patch); history.push({ id, scene: snap.scene, why: v.why, changes: v.changes, patch: v.patch }); }
        rec.patch = v.patch;
        rec.critique_due = !!key && id % cfg.cosmos_every === 0;
        write(rec); return rec;
      } finally { busy = false; }
    },
    /** Cosmos Reason on a short frame sequence. The answer is the model's opinion, shown verbatim, never a witness. */
    async critique({ tick, frames, intent, engine }) {
      const { cfg, key } = conf();
      if (!key) return { skipped: 'no key: the critique needs the hosted model, and none is simulated' };
      if (!Array.isArray(frames) || !frames.length || frames.length > 6 || frames.some((f) => typeof f !== 'string' || !/^data:image\/(jpeg|png);base64,/.test(f) || f.length > 400e3)) throw new Error('frames: 1-6 small data: images');
      const t = budget(cacheDir, cfg).take(); if (!t.ok) return { skipped: t.why };
      // the page's frames() turns the camera 0.12 rad between grabs: one moment from several angles, not a time sequence. The first
    // critique (2026-12-05) read the angle change as 'abrupt position jumps between frames', because this prompt said 'consecutive'.
    const q = `These ${frames.length} frames show ONE moment of an X3D scene (exported from Blender geometry nodes and drawn by ${engine}) from ${frames.length} camera angles about 7 degrees apart; differences between them come from the camera moving, not the objects. The scene's last change: ${String(intent || 'none').slice(0, 300)}. Does the geometry look physically plausible at this moment? What looks off? Answer in at most 4 sentences.`;
      const content = [{ type: 'text', text: q }, ...frames.map((url) => ({ type: 'image_url', image_url: { url } }))];
      const r = await chat(key, cfg.critic, [{ role: 'user', content }], 400, { think: /cosmos/.test(cfg.critic) });   // Cosmos Reason is left as it is; Nemotron VL answers directly
      const rec = { critique_of: tick, when: new Date().toISOString(), model: r.model, stands_in_for: /cosmos/.test(cfg.critic) ? undefined : cfg.critic_stands_in_for, ms: r.ms, engine, frames: frames.map((f) => sha(f).slice(0, 12)), text: r.text.slice(0, 2000) };
      write(rec); return rec;
    },
    verdict(tick, rows) { write({ verdict_of: tick, when: new Date().toISOString(), rows }); },
    validate,
  };
}
