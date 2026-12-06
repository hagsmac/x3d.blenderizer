// The tour: every scene, rebuilt by the real Blender (or replayed from bakes when it is down), graded by every witness and
// every failing control, into one scene × witness matrix. The matrix is the claim the demo makes, in one picture:
// "this many verdicts, this many engines, this many scenes, and each control shown able to fail".
// Each finished tour is saved by the hub (cache/tour-latest.json), so the last one can be shown without rerunning.

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v) => (Number.isFinite(+v) && v !== null && v !== '' ? String(+v) : '?');   // a saved tour is data: its numbers are coerced, never interpolated as they came
const idOf = (name) => name.split(' · ')[0];
// natural order: 1, 2, 4, 4b, 4c, 4g, 4gc, 12a … with witnesses first, then their controls
const ord = (id) => { const m = id.match(/^(\d+)([a-z]*)$/) || [0, 99, id]; return +m[1] * 100 + (m[2] ? m[2].charCodeAt(0) - 96 + (m[2].length > 1 ? m[2].charCodeAt(1) / 1000 : 0) : 0); };

/** What a cell means. For a witness, pass = the engines agree; for a control, pass = the planted fault was caught. */
function tone(r) {
  if (!r) return 'none';
  if (/^SKIP|LOGGED|not graded/i.test(r.verdict)) return 'skip';
  if (r.pass) return /NEAR/.test(r.verdict) ? 'near' : 'ok';
  return 'far';
}

/** The scoreboard as HTML (every value escaped). Used by the live drawer and by the static replay. */
export function scoreboard(tour, { closable = true } = {}) {
  const sids = tour.scenes.map((s) => s.scene), ids = new Map();
  for (const s of tour.scenes) for (const r of s.rows) if (!ids.has(r.id)) ids.set(r.id, { name: r.name, control: r.control });
  const rows = [...ids.entries()].sort((a, b) => (a[1].control - b[1].control) || ord(a[0]) - ord(b[0]));
  const all = tour.scenes.flatMap((s) => s.rows), wit = all.filter((r) => !r.control && tone(r) !== 'skip'), ctl = all.filter((r) => r.control && tone(r) !== 'skip');
  const tally = (xs, t) => xs.filter((r) => tone(r) === t).length;
  const engines = new Set(); for (const r of all) for (const e of ['X_ITE', 'three.js', 'Babylon', 'x3d.wgpu', 'Blender', 'USD']) if (r.detail.includes(e)) engines.add(e);
  const cell = (s, id) => { const r = s.rows.find((x) => x.id === id); return `<td class="c ${tone(r)}" title="${r ? esc(r.name + ' — ' + r.detail) : 'not run on this scene'}">${r ? esc(r.verdict.replace(/^AGREE /, '').replace(/^caught /, '')) : '·'}</td>`; };
  const lab = tour.mode === 'live' ? `live Blender ${esc(tour.blender || '')}` : 'SIMULATED: baked presets, Blender not connected';
  return `
    <div class="tour-head"><b>Tour</b> <span class="mode ${esc(tour.mode)}">${lab}</span>
      <span class="tour-when">${esc(new Date(tour.started).toLocaleString())}${tour.finished ? ` · ${((tour.finished - tour.started) / 60000).toFixed(1)} min` : ' · running…'}</span>${closable ? '<button id="tour-x">close</button>' : ''}</div>
    <div class="tour-big">
      <div><b>${tour.scenes.length}</b><span>scenes</span></div>
      <div><b>${engines.size}</b><span>engines &amp; lanes named</span></div>
      <div><b class="${tally(wit, 'far') ? 'far' : 'ok'}">${tally(wit, 'ok') + tally(wit, 'near')}/${wit.length}</b><span>witness verdicts agree</span></div>
      <div><b class="${tally(ctl, 'far') ? 'far' : 'ok'}">${ctl.length - tally(ctl, 'far')}/${ctl.length}</b><span>planted faults caught</span></div>
    </div>
    <div class="tour-scroll"><table><thead><tr><th></th>${sids.map((s) => `<th>${esc(s)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(([id, m]) => `<tr class="${m.control ? 'tctl' : ''}"><th title="${esc(m.name)}">${esc(m.name.length > 34 ? m.name.slice(0, 33) + '…' : m.name)}</th>${tour.scenes.map((s) => cell(s, id)).join('')}</tr>`).join('')}
    </tbody></table></div>
    <p class="tour-note">Hover a cell for the witness's own numbers. Green: engines agree (witness) or the fault was caught (control). Amber: NEAR, inside a tolerance stated before the run. Grey: logged or skipped, not graded. Red: FAR, or a control MISSED. ${tour.scenes.map((s) => `${esc(s.scene)} ${(s.ms / 1000).toFixed(0)} s`).join(' · ')}</p>`;
}

/** The library catalogue: one row per scene (84 don't fit as columns). Every value escaped. */
export function catalogue(sw) {
  const all = sw.scenes, graded = (id) => all.map((s) => s.rows.find((r) => r.id === id)).filter((r) => r && !/SKIP|LOGGED/.test(r.verdict));
  const ok = (id) => { const g = graded(id); return `${g.filter((r) => r.pass).length}/${g.length}`; };
  const trips = all.map((s) => s.trip).filter(Boolean), keptRoutes = trips.reduce((a, t) => a + (+t.routesB || 0), 0), allRoutes = trips.reduce((a, t) => a + (+t.routesA || 0), 0);
  const lostTypes = {}; for (const t of trips) for (const k of t.lost) lostTypes[k] = (lostTypes[k] || 0) + 1;
  const v = (s, id) => { const r = s.rows.find((x) => x.id === id); return r ? `<td class="c ${tone(r)}" title="${esc(r.name + ' — ' + r.detail)}">${esc(r.verdict.replace(/^AGREE /, ''))}</td>` : '<td class="c none">·</td>'; };
  return `
    <div class="tour-head"><b>Library sweep</b> <span class="mode ${esc(sw.mode)}">${sw.mode === 'live' ? `every scene through live Blender ${esc(sw.blender || '')}` : 'SIMULATED: authored files only'}</span>
      <span class="tour-when">${esc(new Date(sw.started).toLocaleString())}${sw.finished ? ` · ${((sw.finished - sw.started) / 60000).toFixed(1)} min` : ` · ${all.length} done, running…`}</span><button id="lib-again">run again</button><button id="tour-x">close</button></div>
    <div class="tour-big">
      <div><b>${num(all.length)}</b><span>authored scenes</span></div>
      <div><b>${esc(ok('1'))}</b><span>1 · Blender's render = X_ITE</span></div>
      <div><b>${esc(ok('1c'))}</b><span>1c · colour swap caught</span></div>
      <div><b>${esc(ok('6'))}</b><span>6 · Rust reader agrees</span></div>
      <div><b>${num(keptRoutes)}/${num(allRoutes)}</b><span>ROUTEs kept through Blender</span></div>
    </div>
    <p class="tour-note">Lost through Blender (scenes affected): ${Object.entries(lostTypes).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${esc(k)} ${n}`).join(', ') || 'nothing'}.</p>
    <div class="tour-scroll"><table class="cat"><thead><tr><th>scene</th><th>1</th><th>1c</th><th>6</th><th>shapes</th><th>ROUTEs</th><th>lost through Blender</th><th>s</th></tr></thead><tbody>
      ${all.map((s) => { const t = s.trip; return `<tr><th title="${esc(s.scene)}">${esc(s.scene.replace(/^L:/, ''))}</th>${v(s, '1')}${v(s, '1c')}${v(s, '6')}<td>${t ? `${num(t.a.shapes)}→${num(t.b.shapes)}` : '·'}</td><td class="${t && t.routesB < t.routesA ? 'far' : ''}">${t ? `${num(t.routesA)}→${num(t.routesB)}` : '·'}</td><td>${t ? esc(t.lost.join(', ') || '—') : esc(s.error || '·')}</td><td>${num((s.ms / 1000).toFixed(0))}</td></tr>`; }).join('')}
    </tbody></table></div>
    <p class="tour-note">Each scene: x3d-blender-io imports the authored file into Blender, exports it again; Blender renders it (witness 1 against X_ITE drawing the re-export, unlit), 1c recolours the most common material and must be caught, 6 reads the re-export with x3d.wgpu's Rust loader, and witness 17 counts what survived (x3d-view on both documents, plus a tag census). Hover a cell for its numbers.</p>`;
}

export function init({ api, refresh, Referee, S, drawGraph, $ }) {
  const box = document.createElement('aside'); box.id = 'tour'; box.hidden = true; document.body.append(box);
  let tour = null, running = false;

  function draw() {
    if (!tour) { box.innerHTML = '<div class="tour-head"><b>Tour</b><button id="tour-x">close</button></div><p class="tour-note">No tour yet. Press <b>run tour</b> in the header.</p>'; $('tour-x').onclick = () => (box.hidden = true); return; }
    box.innerHTML = tour.kind === 'library' ? catalogue(tour) : scoreboard(tour);
    if ($('lib-again')) $('lib-again').onclick = () => run({ kind: 'library' });
    $('tour-x').onclick = () => (box.hidden = true);
  }

  async function show(kind = 'tour') {   // the header buttons toggle; each shows its own latest run
    if (!box.hidden && (tour && (tour.kind || 'tour')) === kind) { box.hidden = true; return; } box.hidden = false;
    if (!tour || (tour.kind || 'tour') !== kind) { const r = await api({ op: 'tour-latest', kind }).catch(() => null); tour = r && r.tour; }
    if (!tour && kind === 'library') return run({ kind: 'library' });
    draw(); }

  async function run({ kind = 'tour' } = {}) {
    if (running) return; running = true; S.touring = true; $('tour-run').disabled = true; $('lib-run').disabled = true; box.hidden = false;   // S.touring holds the agent's timer
    const lib = kind === 'library', start = S.status.scene, scenes = lib ? S.library.scenes.map((q) => q.id) : S.status.scenes.flatMap((s) => (s === 'G5' ? ['G5', 'G5:Raccoons'] : [s]));
    // G5 is two stops: Niantic's horned lizard, then the raccoon family (Show 1). Each capture is a whole environment, so side by side they overlap
    // the run owns its record (`rec`); the drawer may show another saved run meanwhile, and shows this one again on its next step
    const rec = { kind, started: Date.now(), mode: S.status.mode, blender: S.status.version || null, scenes: [] }; tour = rec; draw();
    const redraw = () => { if (tour === rec || box.hidden) { tour = rec; draw(); } };
    try {
      for (const sid of scenes) {
        const [base, variant] = sid.split(':'), t0 = performance.now(); $('scene-sel').value = base; $('verdict').textContent = `${lib ? 'library sweep' : 'tour'}: building ${sid} (${rec.scenes.length + 1}/${scenes.length})…`;
        Referee.rows = []; Referee.draw(); let error = null;
        try {
          await api({ op: 'build', scene: base }); if (variant === 'Raccoons') await api({ op: 'set', name: 'Show', value: 1 }); drawGraph(await api({ op: 'graph' }));
          await refresh();                 // export, four engines load, witnesses
          if (lib) await Referee.c1(); else await Referee.controls();        // the failing controls (a sweep: 1c only)
          if (S.m4 && !lib) { try { await S.m4.ribbon(); } catch { /* x3dom census is shown, not graded */ } }
          if (!lib) try { await api({ op: 'replay-save', stamp: tour.started, scene: sid.replace(':', '-'), x3d: S.doc, shot: S.shot }); } catch (e) { console.warn('replay-save', sid, e); }   // for the static replay
        } catch (e) { error = String(e && e.message || e).slice(0, 300); console.warn('tour', sid, e); }
        // a scene that throws is a red row of its own, never a silently shorter tour
        const rows = Referee.rows.map((r) => ({ id: idOf(r.name), name: r.name, verdict: String(r.verdict), pass: !!r.pass, control: !!r.control, detail: String(r.detail || '').slice(0, 600) }));
        if (error) rows.push({ id: '0', name: '0 · tour step', verdict: 'ERROR', pass: false, control: false, detail: error });
        const tr = lib && S.lastTrip && S.lastTrip.id === sid ? S.lastTrip : null;
        rec.scenes.push({ scene: sid, ms: performance.now() - t0, rows, error, trip: tr && { a: { shapes: tr.a.shapes, triangles: tr.a.triangles }, b: { shapes: tr.b.shapes, triangles: tr.b.triangles }, routesA: tr.routesA, routesB: tr.routesB, lost: tr.lost, kept: tr.kept } });
        redraw();
      }
      rec.finished = Date.now(); redraw();
    } finally {
      try { await api({ op: 'tour-save', tour: rec }); } catch (e) { console.warn('tour save', e); }
      S.touring = false;
      $('scene-sel').value = start; await api({ op: 'build', scene: start }); drawGraph(await api({ op: 'graph' })); await refresh();
      running = false; $('tour-run').disabled = false; $('lib-run').disabled = false;
    }
  }

  $('tour-run').onclick = () => run(); $('tour-show').onclick = () => show('tour'); $('lib-run').onclick = () => show('library');
  return { run, show };
}
