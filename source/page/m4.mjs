// M4: the live agent (SPEC §9), the Cosmos critique (§7.1), witnesses 7 and 8, and the x3dom ribbon + census (§4).
// The page schedules; the hub holds the key, asks the model, validates and applies. Every model answer shown here is labelled
// as the model's opinion; only the referee's witnesses are verdicts.
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60e3;

export function init({ api, refresh, Referee, S, frames }) {
  const A = (window.BZ.agent = { info: null, next: 0, remaining: 0, lastFire: 0, ticks: [], applied: 0, refused: 0, running: false, x3domEvery: 2 });
  const pick = () => (5 + Math.random() * 5) * MIN;   // 5-10 min, uniformly jittered
  A.remaining = pick();

  // ---------- header pill, fire-now, ticker ----------
  const pill = $('agent-pill'), fire = $('fire-now'), tick = $('ticker');
  const fmt = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const paint = () => {
    const i = A.info; if (!i) return;
    const b = i.budget, hidden = document.hidden;
    pill.className = 'agent-pill ' + (i.keyShown ? 'live' : 'scripted');
    pill.textContent = `agent ${i.keyShown ? i.model.replace(/^nvidia\//, '') + ' · ' + i.keyShown : 'SCRIPTED (no key)'} · ${A.running ? 'thinking…' : hidden ? 'paused (tab hidden)' : 'next ' + fmt(A.remaining)} · ${b.hour}/${b.perHour} h · ${b.day}/${b.perDay} d`;
    const wait = MIN - (Date.now() - Math.max(A.lastFire, i.budget?.last || 0));   // the hub's clock too: a tick fired elsewhere also starts the gap fire.disabled = A.running || wait > 0; const e8 = $('escalate'); if (e8) { e8.disabled = fire.disabled || !i.keyShown; e8.title = i.keyShown ? 'one tick on ' + i.escalate : 'needs the key'; } fire.title = wait > 0 ? `again in ${Math.ceil(wait / 1000)} s (one per minute)` : 'ask the agent now';
  };
  const line = (cls, html) => { const d = document.createElement('div'); d.className = 't ' + cls; d.innerHTML = html; tick.prepend(d); while (tick.children.length > 60) tick.lastChild.remove(); };
  const refreshInfo = async () => { A.info = await api({ op: 'agent-info' }); paint(); };

  let last = performance.now();
  setInterval(() => { const now = performance.now(), dt = now - last; last = now; if (!document.hidden && !A.running && !S.touring && window.BZ.ready) { /* a tour switches scenes under the agent: hold the timer */ A.remaining -= dt; if (A.remaining <= 0) run('timer'); } paint(); }, 1000);
  fire.onclick = () => run('fire now');
  const esc8 = $('escalate'); if (esc8) esc8.onclick = () => run('escalated', true);

  // ---------- one tick ----------
  async function run(why, escalate = false) {
    if (A.running) return; A.running = true; A.lastFire = Date.now(); A.remaining = pick(); paint();
    try {
      const { tick: r } = await api({ op: 'agent-tick', escalate });
      if (r.skipped) { line('skip', `#${r.id} skipped: ${esc(r.skipped)}`); return; }
      const who = r.model === 'scripted' ? '<b>SCRIPTED</b>' : `<b>${esc(r.model)}</b> (${(r.ms / 1000).toFixed(1)} s)`;
      if (!r.valid) {
        A.refused++; line('bad', `#${r.id} ${who} · reply <b>refused</b>, nothing applied: ${esc(r.errors.join('; '))}<br><code>${esc(r.reply.slice(0, 240))}</code>`);
        witness7(r, null); return;
      }
      const pt = (r.patch || []).map((o) => `<b>${esc(o.node)}.${esc(o.field)} = ${esc(o.value)}</b>${o.clamped ? ` <span class="clamp">(asked ${esc(o.asked)}, clamped)</span>` : ''}`).join(', ');
      line('ok', `#${r.id} ${who} · ${pt ? 'x3d_patch ' + pt + (r.changes.length ? '; ' : '') : ''}${r.changes.map((c) => `${esc(c.name)} ${+c.was.toFixed(3)} → <b>${+c.value.toFixed(3)}</b>${c.clamped ? ` <span class="clamp">(asked ${+c.asked.toFixed(3)}, clamped)</span>` : ''}`).join(', ')} — “${esc(r.why)}” <small>(${why})</small>`);
      await refresh();
      const after = (await api({ op: 'params' })).params;
      A.applied++; witness7(r, after);
      const rows = Referee.rows.filter((x) => !x.control).map((x) => [x.name, x.verdict]);
      await api({ op: 'agent-verdict', tick: r.id, rows });
      line('ref', `#${r.id} referee after the change: ${rows.map(([n, v]) => `${esc(n.split(' · ')[0])} ${esc(v)}`).join(' · ')}`);
      if (r.critique_due) await critique(r);
      if (r.id % A.x3domEvery === 0) await ribbon();
    } catch (e) { line('bad', `tick failed: ${esc(e.message)}`); }
    finally { A.running = false; await refreshInfo(); }
  }

  // ---------- witness 7: every applied change is exactly a validated change; malformed replies are refused ----------
  function witness7(r, after) {
    Referee.rows = Referee.rows.filter((x) => !/^7 ·/.test(x.name));
    let ok = true, detail;
    if (after) {
      const doc = S.doc || '', patchOk = (r.patch || []).every((o) => o.field === 'keyWarp' ? new RegExp(`Interpolator DEF="${o.node}" key="`).test(doc) : new RegExp(`<TimeSensor DEF="${o.node}"[^>]*${o.field}="${o.value}"`).test(doc));
      const off = r.changes.filter((c) => { const p = after.find((q) => q.name === c.name); return !p || Math.abs(p.value - c.value) > 1e-3 * Math.max(1, Math.abs(c.value)); });
      ok = off.length === 0 && patchOk;
      detail = `tick #${r.id}: ${r.changes.length} change(s) and ${(r.patch || []).length} patch edit(s) passed the schema; Blender ${off.length ? 'holds different values for ' + off.map((c) => c.name).join(', ') : 'holds exactly those values'}${(r.patch || []).length ? `, and the exported document ${patchOk ? 'carries the patch' : 'does NOT carry the patch'}` : ''}`;
    } else detail = `tick #${r.id}: the reply failed the schema and nothing was applied`;
    Referee.add({ name: '7 · Agent schema', pass: ok, verdict: ok ? 'AGREE' : 'FAR', detail: `${detail}; this session ${A.applied} applied, ${A.refused} refused` });
  }
  async function control7() {
    const p = (S.status.params[0] || {}).name || 'Count';
    let unknown = 'NoSuchInput'; while (S.status.params.some((q) => q.name === unknown)) unknown += '_';   // G4 really has a 'Gravity' input
    const bad = [
      ['prose, not JSON', 'Sure! I would increase the count to make it denser.'],
      ['value is a string', JSON.stringify({ set: [{ path: p, value: 'lots' }], why: 'denser' })],
      ['unknown input', JSON.stringify({ set: [{ path: unknown, value: 1 }], why: 'no such input' })],
      ['extra key', JSON.stringify({ set: [{ path: p, value: 1 }], why: 'x', route: '<ROUTE/>' })],
      ['patch outside the whitelist (SFTime into a TimeSensor)', JSON.stringify({ x3d_patch: [{ node: 'TS_any', field: 'startTime', value: 0 }], why: 'restart' })],
      ['empty set', JSON.stringify({ set: [], why: 'nothing' })],
      ['no change (the input\'s current value)', JSON.stringify({ set: [{ path: p, value: (S.status.params[0] || {}).value ?? 0 }], why: 'same again' })],
    ];
    const st = (await api({ op: 'agent-info' })).steer, cool = st && st.cooling && st.cooling[0], cp = cool && S.status.params.find((q) => q.name === cool);
    if (cp) bad.push([`a cooling-down input (${cool})`, JSON.stringify({ set: [{ path: cool, value: cp.value === cp.min ? cp.max : cp.min }], why: 'same lever again' })]);
    const out = []; for (const [label, text] of bad) { const { result } = await api({ op: 'agent-validate', text }); out.push([label, result.ok]); }
    const caught = out.every(([, ok]) => !ok);
    Referee.rows = Referee.rows.filter((x) => !/^7c/.test(x.name));
    Referee.add({ control: true, name: '7c · malformed replies', pass: caught, verdict: caught ? 'caught' : 'MISSED', detail: out.map(([l, ok]) => `${l}: ${ok ? 'ACCEPTED' : 'refused'}`).join('; ') + ' (all must be refused)' });
  }

  // ---------- witness 8: the key tripwire ----------
  async function witness8() {
    let t;
    try { t = await api({ op: 'tripwire' }); } catch (e) {
      if (!e.unavailable) throw e;
      // a hosted copy has no checkout, git hooks or key file to inspect: say so, grade nothing
      Referee.rows = Referee.rows.filter((x) => !/^8/.test(x.name));
      Referee.add({ name: '8 · Key tripwire', pass: true, verdict: 'SKIP', detail: 'not available on this host: ' + e.message + '. Not counted. (The key here is a Space secret, read by the hub only; the page never receives it.)' });
      return;
    }
    Referee.rows = Referee.rows.filter((x) => !/^8/.test(x.name));
    const clean = t.trackedHits.length === 0, hooked = /tools\/hooks$/.test(t.hooksPath || '');
    Referee.add({ name: '8 · Key tripwire', pass: clean && hooked, verdict: clean && hooked ? 'AGREE' : 'FAR', detail: `git grep over tracked files: ${clean ? 'no' : t.trackedHits.length} key-shaped strings${clean ? '' : ' in ' + t.trackedHits.join(', ')}; hooks ${hooked ? 'installed (pre-commit, pre-push)' : 'NOT installed'}; key ${A.info && A.info.keyShown ? `held by the hub only (${A.info.keySource}), page sees ${A.info.keyShown}` : 'not configured'}` });
    const c = t.control || {}, caught = c.fakeKeyBlocked === true && c.cleanCommitAllowed === true;
    Referee.add({ control: true, name: '8c · planted fake key', pass: caught, verdict: caught ? 'caught' : 'MISSED', detail: c.error ? 'control did not run: ' + c.error : `scratch repo with these hooks: clean commit ${c.cleanCommitAllowed ? 'allowed' : 'BLOCKED'}, commit holding a fake nvapi-TEST… key ${c.fakeKeyBlocked ? 'blocked' : 'ALLOWED'} (must be blocked)` });
  }

  // ---------- Cosmos critique: a short sequence from x3d.wgpu (X_ITE if wgpu gave blank frames) ----------
  async function critique(r) {
    line('cos', `#${r.id} asking the critic model for a critique…`);
    const f = await frames(4);
    const c = (await api({ op: 'agent-critique', tick: r.id, frames: f.frames, engine: f.engine, intent: r.why })).critique;
    if (c.skipped) return line('skip', `#${r.id} critique skipped: ${esc(c.skipped)}`);
    line('cos', `#${r.id} <b>${esc(c.model)}</b>${c.stands_in_for ? ` (stand-in for ${esc(c.stands_in_for)}, which this key cannot call)` : ''} on ${f.frames.length} ${esc(f.engine)} frames — <i>model's opinion, not a witness:</i> ${esc(c.text)}`);
  }

  // ---------- x3dom ribbon + census ----------
  const frame = $('x3dom-frame'), strip = $('ribbon'); let seq = 0; const waits = new Map();
  addEventListener('message', (ev) => { if (ev.origin === location.origin && ev.data && ev.data.type === 'x3dom-done') { const w = waits.get(ev.data.id); if (w) { waits.delete(ev.data.id); w(ev.data); } } });
  async function ribbon() {
    if (!S.doc) return;
    const id = ++seq, done = new Promise((ok) => { waits.set(id, ok); setTimeout(() => { if (waits.delete(id)) ok({ error: 'x3dom gave no frame in 20 s' }); }, 20000); });
    frame.contentWindow.postMessage({ type: 'x3dom-load', id, xml: S.doc }, location.origin);
    const xi = await frames(1, 'X_ITE'), r = await done;
    const card = document.createElement('figure'), when = new Date().toLocaleTimeString();
    const mk = (src, label) => { const d = document.createElement('div'); if (src) { const i = new Image(); i.src = src; d.append(i); } else d.textContent = '—'; const c = document.createElement('span'); c.textContent = label; d.append(c); return d; };
    card.append(mk(r.png, r.error ? 'x3dom: ' + r.error : `x3dom ${r.version}`), mk(xi.frames[0], 'X_ITE'));
    const cap = document.createElement('figcaption'); cap.textContent = `${S.status.scene} · ${when}`; card.append(cap); strip.prepend(card); while (strip.children.length > 8) strip.lastChild.remove();
    if (r.census) { A.census = r.census; try { await api({ op: 'x3dom-census', scene: S.status.scene, census: r.census, version: r.version }); } catch (e) { if (!e.unavailable) throw e; /* a hosted hub does not keep the cross-scene census file: this scene's census is still shown */ } drawCensus(); }
  }
  function drawCensus() {
    const c = A.census, box = $('census'); if (!c) return;
    const missing = Object.entries(c.nodes).filter(([, v]) => !v.known), fields = Object.entries(c.unknownFields).sort((a, b) => b[1] - a[1]);
    const prio = Object.entries(c.nodes).filter(([, v]) => v.priority);
    box.innerHTML = `<b>x3dom census</b> (${S.status.scene}): ${Object.keys(c.nodes).length} node types, <b>${missing.length}</b> unknown to x3dom${missing.length ? ': ' + esc(missing.map(([k, v]) => `${k}×${v.count}`).join(', ')) : ''}; <b>${fields.length}</b> fields it ignores${fields.length ? ': ' + esc(fields.slice(0, 6).map(([k, n]) => `${k}×${n}`).join(', ')) : ''}.` + (prio.length ? ` Priority nodes here: ${esc(prio.map(([k, v]) => `${k} (${v.priority}, ${v.known ? 'known' : 'missing'})`).join(', '))}.` : '');
  }
  $('x3dom-now').onclick = () => ribbon();
  // the census over every scene, so the patch list is ranked across all of them
  async function censusAll() {
    const start = S.status.scene;
    for (const sid of S.status.scenes) { await api({ op: 'build', scene: sid }); await refresh(); await ribbon(); }
    await api({ op: 'build', scene: start }); await refresh();
  }

  refreshInfo();
  return { run, control7, witness8, ribbon, censusAll };
}
