// The muse (tile J) and x3d.accret, its ledger. A second agent that never touches the scene: two or three times an hour,
// while someone has the page open, it reads what this project is (SPEC headings, the ROADMAP launch points, the Loom's
// laws and loop, the live scene and its last verdicts) and what it has already proposed, and proposes ONE idea, or fuses
// two earlier ones into one. Every idea must name a witness and the failing control that would prove the witness can fail.
//
// x3d.accret is append-only (accret/ideas.jsonl, committed with the repo). Nothing is rewritten: an idea's state is the last
// reaction to it (keep, drop, built). Kept ideas are fed back as what the user wants more of; dropped ones as what to avoid;
// fusions carry their parents' ids, so the ledger is a lineage graph that grows. accret/ACCRET.md is regenerated from the
// ledger for people to read; the .jsonl is the record.
//
// Spend: the same NVIDIA key and the same 300-a-day budget as the steering agent (hub/agent.mjs budget()), plus the muse's
// own cap of 3 an hour. Model replies are opinions; an idea is a proposal, never an action.
import { readFileSync, existsSync, appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, budget, chat } from './agent.mjs';

export const SCHEMA = 'x3d.accret/1';
const TOUCHES = ['x3d', 'loom', 'blender', 'usd', 'wgpu', 'xite', 'babylon', 'threejs', 'x3dom', 'splats', 'physics', 'referee', 'bridges', 'agent', 'demo', 'xray', 'x3d_mcp'];
const SIZES = ['S', 'M', 'L'];

/** The project as the muse sees it, rebuilt each turn from files on disk (so a ROADMAP edit reaches the next idea). */
function contextPack(root) {
  const read = (f, n = 1e9) => { try { return readFileSync(f, 'utf8').slice(0, n); } catch { return ''; } };
  const spec = read(join(root, 'SPEC.md')).split('\n').filter((l) => /^#{2,3} /.test(l)).map((l) => l.replace(/^#+ /, '')).join('; ');
  const road = read(join(root, 'ROADMAP.md')).split('\n').filter((l) => /^\| \d+ \|/.test(l)).map((l) => { const c = l.split('|'); return `#${c[1].trim()} ${c[2].replace(/\*\*/g, '').trim().slice(0, 220)} [gate: ${(c[5] || '').trim().slice(0, 40)}]`; }).join('\n');
  // the Loom's laws (§3) and loop (§4), distilled: headings and the first sentence under each, about 5 KB
  const loomF = [join(root, '..', 'kits-x3d.loom', 'repo', 'LOOM-v1.md'), join(root, '..', 'x3d.loom-physics', 'LOOM-v1.md')].find((f) => existsSync(f));
  let loom = '';
  if (loomF) {
    const t = read(loomF), a = t.indexOf('## 3. The laws'), b = t.indexOf('## 5. Artefacts');
    const part = a >= 0 && b > a ? t.slice(a, b) : t.slice(0, 20000), out = []; let took = false;
    for (const l of part.split('\n')) { if (/^#{2,4} /.test(l)) { out.push(l.replace(/^#+ /, '§ ')); took = false; } else if (!took && l.trim() && !/^\|/.test(l)) { out.push('  ' + l.trim().split(/(?<=\.)\s/)[0].slice(0, 200)); took = true; } }
    loom = out.join('\n').slice(0, 5200);
  }
  return { spec: spec.slice(0, 1800), road, loom };
}

const X3D_FACTS = `X3D 4.0/4.1 (ISO/IEC 19775): scene graph + event graph (ROUTEs, sensors, interpolators, Scripts), PROTO/ExternProto, profiles and components as conformance contracts; components include RigidBodyPhysics, HAnim (humanoids), Particle Systems, NURBS, CAD geometry, Geospatial, Layering, Volume rendering, Texturing3D, Sound with spatial audio (4.0, Web Audio graph), glTF loading via Inline (4.0), PhysicalMaterial (PBR), EnvironmentLight, and GaussianSplats (4.1 draft). Encodings: XML, ClassicVRML, JSON, binary (EXI). The constellation here: x3d-blender-io (Blender exporter/importer), x3d.nVidia (X3D→OpenUSD translator), x3d.wgpu (Rust/WebGPU renderer, wasm), x3d.threejs bridge, X_ITE (reference browser), x3dom, x3d.xray (evidence/authoring ledger), x3d.loom (the Loom protocol: witnesses with failing controls, receipts, fold-back), x3d_mcp (MCP server: grammar/meaning witness, not yet called by Blenderizer).`;

function prompt(ctx, snap, ideas, fuse) {
  const live = ideas.filter((i) => i.state !== 'drop'), kept = ideas.filter((i) => i.state === 'keep' || i.state === 'built'), dropped = ideas.filter((i) => i.state === 'drop');
  const line = (i) => `${i.id} [${i.state}${i.kind === 'fusion' ? ', fusion of ' + i.builds_on.join('+') : ''}] ${i.title} :: ${i.pitch.slice(0, 160)}`;
  const sys = `You are the muse of Blenderizer v2, a live demo where real Blender geometry nodes are exported to X3D and drawn by four engines (X_ITE, Babylon, three.js, x3d.wgpu) while a referee grades whether they agree, with an OpenUSD hinge (tile F) and endpoint bridges (tile H: Omniverse, Isaac, Unreal, Unity, Cosmos, X3D-Edit). You know the X3D framework and the Loom protocol. You propose ideas that would make the demo more striking AND advance X3D, never ideas that only decorate. Every idea must be checkable the Loom's way: a witness (an automated check that grades it) and a failing control (a deliberate break the witness must catch). Prefer ideas that are free and local; mark anything needing money, downloads or leaving the Mac in first_step as [YES-gate]. Reply with ONE JSON object and nothing else:
{"title":"<= 80 chars","pitch":"<= 450 chars: what it is and why it lands","builds_on":[<ids of earlier ideas, [] if none>],"touches":[<from: ${TOUCHES.join(', ')}>],"first_step":"<= 200 chars, a concrete file or command","witness":"<= 200 chars","control":"<= 200 chars","size":"S|M|L","why_now":"<= 160 chars, tied to the live scene or a verdict"}`;
  const ask = fuse
    ? `FUSION TURN: smash these two ideas together into ONE stronger idea that neither is alone. Set builds_on to exactly ["${fuse[0].id}","${fuse[1].id}"].\n- ${line(fuse[0])}\n- ${line(fuse[1])}`
    : 'Propose ONE new idea. It must not repeat an idea in the ledger; it may build on one (name it in builds_on).';
  const user = `X3D: ${X3D_FACTS}

SPEC sections: ${ctx.spec}

ROADMAP launch points:
${ctx.road}

The Loom (laws and loop, distilled):
${ctx.loom}

Live now: scene ${snap.scene} (${snap.title}), mode ${snap.mode}; last referee verdicts: ${snap.verdicts.length ? snap.verdicts.map(([n, v]) => `${n}: ${v}`).join('; ').slice(0, 900) : 'none yet'}.

x3d.accret so far (${ideas.length} ideas):
${live.slice(-14).map(line).join('\n') || '(empty: you are the first)'}
${kept.length ? `\nThe user KEPT these (want more in this direction): ${kept.slice(-6).map((i) => i.id + ' ' + i.title).join('; ')}` : ''}${dropped.length ? `\nThe user DROPPED these (avoid): ${dropped.slice(-6).map((i) => i.title).join('; ')}` : ''}

${ask}`;
  return [{ role: 'system', content: sys }, { role: 'user', content: user }];
}

/** Word-set overlap of two ideas' title + pitch (0..1). Above NOVELTY an idea counts as a repeat and is refused. */
const words = (s) => new Set(String(s).toLowerCase().replace(/[^a-z0-9.]+/g, ' ').split(' ').filter((w) => w.length > 3));
export const NOVELTY = 0.5;
export function similarity(a, b) {
  const A = words(a.title + ' ' + a.pitch), B = words(b.title + ' ' + b.pitch); let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.max(1, Math.min(A.size, B.size) + 0.5 * Math.abs(A.size - B.size));
}

/** Strict, like witness 7: one object, known keys, sizes, enums; parents must exist; fusions name exactly their two parents. */
export function validateIdea(text, ideas, fuse) {
  const errors = [], body = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let o; try { o = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)); } catch { return { ok: false, errors: ['not a single JSON object'] }; }
  const need = { title: 80, pitch: 450, first_step: 200, witness: 200, control: 200, why_now: 160 };
  for (const [k, n] of Object.entries(need)) if (typeof o[k] !== 'string' || !o[k].trim() || o[k].length > n + 40) errors.push(`${k} must be a non-empty string of at most ${n} characters`);
  if (!Array.isArray(o.builds_on) || o.builds_on.some((x) => typeof x !== 'string')) errors.push('builds_on must be a list of ids');
  else { const bad = o.builds_on.filter((x) => !ideas.some((i) => i.id === x)); if (bad.length) errors.push('builds_on names ideas not in the ledger: ' + bad.join(', ')); }
  if (fuse && (!Array.isArray(o.builds_on) || fuse.some((f) => !o.builds_on.includes(f.id)))) errors.push(`a fusion must build on ${fuse.map((f) => f.id).join(' and ')}`);
  if (!Array.isArray(o.touches) || !o.touches.length || o.touches.some((t) => !TOUCHES.includes(t))) errors.push('touches must list areas from the allowed set');
  if (!SIZES.includes(o.size)) errors.push('size must be S, M or L');
  if (!errors.length) { const twin = ideas.filter((i) => i.kind !== 'refused').map((i) => [i, similarity(o, i)]).sort((a, b) => b[1] - a[1])[0]; if (twin && twin[1] > NOVELTY && !(o.builds_on || []).includes(twin[0].id)) errors.push(`repeats ${twin[0].id} "${twin[0].title}" (overlap ${twin[1].toFixed(2)} > ${NOVELTY})`); }
  return errors.length ? { ok: false, errors } : { ok: true, idea: Object.fromEntries(['title', 'pitch', 'builds_on', 'touches', 'first_step', 'witness', 'control', 'size', 'why_now'].map((k) => [k, typeof o[k] === 'string' ? o[k].trim() : o[k]])) };
}

export function makeMuse({ root, dataDir, cacheDir, snapshot, watching, emit }) {
  const dir = join(dataDir || root, 'accret'), log = join(dir, 'ideas.jsonl'); mkdirSync(dir, { recursive: true });
  // a hosted copy starts from the ledger committed with the code, then grows its own (the data folder wins once it exists)
  if (dataDir && dataDir !== root && !existsSync(log) && existsSync(join(root, 'accret', 'ideas.jsonl'))) { writeFileSync(log, readFileSync(join(root, 'accret', 'ideas.jsonl'))); }
  const records = () => { try { return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
  /** Fold the ledger: ideas in order, each with its latest reaction as state. */
  const fold = (recs = records()) => {
    const ideas = recs.filter((r) => r.kind === 'idea' || r.kind === 'fusion').map((r) => ({ ...r, state: 'new' })), by = new Map(ideas.map((i) => [i.id, i]));
    for (const r of recs) if (r.kind === 'reaction' && by.has(r.of)) by.get(r.of).state = r.verdict;
    for (const i of ideas) i.children = ideas.filter((c) => (c.builds_on || []).includes(i.id)).map((c) => c.id);
    return ideas;
  };
  const append = (rec) => { appendFileSync(log, JSON.stringify({ schema: SCHEMA, ...rec }) + '\n'); digest(); };
  function digest() {   // accret/ACCRET.md, for people: kept first, then the rest, lineage shown
    const ideas = fold(), mark = { keep: '★ kept', built: '✓ built', drop: '✗ dropped', new: '· new' };
    const one = (i) => `### ${i.id} · ${i.title}  \`${mark[i.state]}\` \`${i.size}\`\n${i.kind === 'fusion' ? `Fusion of ${i.builds_on.join(' + ')}. ` : i.builds_on.length ? `Builds on ${i.builds_on.join(', ')}. ` : ''}${i.pitch}\n\n- first step: ${i.first_step}\n- witness: ${i.witness}\n- failing control: ${i.control}\n- touches: ${i.touches.join(', ')} · proposed ${i.when.slice(0, 16).replace('T', ' ')} on ${i.scene} by ${i.model}${i.children.length ? `\n- grew into: ${i.children.join(', ')}` : ''}\n`;
    const order = ['keep', 'built', 'new', 'drop'];
    writeFileSync(join(dir, 'ACCRET.md'), `# x3d.accret\n\nIdeas from the Blenderizer muse, accreted. Generated from \`ideas.jsonl\` (schema ${SCHEMA}, append-only); do not edit by hand.\nModel output: proposals, not facts. ${ideas.length} ideas, ${ideas.filter((i) => i.kind === 'fusion').length} fusions, ${ideas.filter((i) => i.state === 'keep').length} kept.\n\n` + order.flatMap((s) => ideas.filter((i) => i.state === s).reverse().map(one)).join('\n'));
  }
  let busy = false, nextAt = 0, timer = null;
  const conf = () => { const c = loadConfig(root); return { ...c, every: [20, 30], perHour: 3, model: c.cfg.escalate }; };
  const recentCalls = () => records().filter((r) => (r.kind !== 'reaction') && Date.now() - Date.parse(r.when) < 3600e3).length;

  async function turn(why) {
    if (busy) throw new Error('the muse is already thinking');
    const c = conf(); if (!c.key) return { skipped: 'no key: the muse needs the hosted model, and none is simulated' };
    if (recentCalls() >= c.perHour) return { skipped: `the muse's cap: ${c.perHour} an hour` };
    const t = budget(cacheDir, c.cfg).take(); if (!t.ok) return { skipped: t.why };
    busy = true;
    try {
      const ideas = fold(), n = ideas.length, pool = ideas.filter((i) => i.state === 'keep').concat(ideas.filter((i) => i.state === 'new').slice(-6));
      let fuse = null;
      if (n >= 2 && n % 3 === 2 && pool.length >= 2) { const a = pool[Math.floor(Math.random() * pool.length)], rest = pool.filter((p) => p.id !== a.id); fuse = [a, rest[Math.floor(Math.random() * rest.length)]]; }
      const snap = await snapshot(), r = await chat(c.key, c.model, prompt(contextPack(root), snap, ideas, fuse), 900, { think: false, temperature: 0.85 });
      const v = validateIdea(r.text, ideas, fuse), base = { when: new Date().toISOString(), model: r.model, ms: r.ms, scene: snap.scene, trigger: why, usage: r.usage || undefined };
      if (!v.ok) { const rec = { kind: 'refused', ...base, errors: v.errors, reply: r.text.slice(0, 1500) }; append(rec); emit('muse', rec); return rec; }
      const id = 'AC-' + String(n + 1).padStart(4, '0'), rec = { kind: fuse ? 'fusion' : 'idea', id, ...base, ...v.idea };
      append(rec); emit('muse', rec); return rec;
    } finally { busy = false; }
  }
  // two or three an hour, jittered, and only while a page is open: nobody watching, no spend
  function schedule() {
    const [a, b] = conf().every, ms = (a + Math.random() * (b - a)) * 60e3; nextAt = Date.now() + ms; clearTimeout(timer);
    timer = setTimeout(async () => { try { if (watching()) await turn('timer'); } catch (e) { console.log('muse:', e.message); } schedule(); }, ms);
    timer.unref?.();
  }
  schedule(); if (existsSync(log)) digest();
  return {
    list() { const c = conf(); return { schema: SCHEMA, ideas: fold(), refused: records().filter((r) => r.kind === 'refused').slice(-5), nextAt, busy, live: !!c.key, model: c.model, perHour: c.perHour, lastHour: recentCalls() }; },
    async now() { const last = records().filter((r) => r.kind !== 'reaction').at(-1); if (last && Date.now() - Date.parse(last.when) < 180e3) throw new Error('the muse rests 3 minutes between turns'); const r = await turn('button'); schedule(); return r; },
    react(id, verdict, note) {
      if (!['keep', 'drop', 'built', 'new'].includes(verdict)) throw new Error('verdict: keep, drop, built or new');
      if (!fold().some((i) => i.id === id)) throw new Error('no such idea: ' + id);
      const rec = { kind: 'reaction', of: id, verdict, when: new Date().toISOString(), note: note ? String(note).slice(0, 300) : undefined }; append(rec); emit('muse', rec); return rec;
    },
  };
}
