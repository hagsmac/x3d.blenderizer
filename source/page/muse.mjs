// Tile J: the muse and x3d.accret. Cards newest first; each shows its lineage (what it builds on, what grew from it),
// the witness and failing control it names, and keep / drop / built. A reaction is appended to the ledger, never edited in.
// Expanded, the tile draws the ledger as a lineage graph: ideas in time order, fusions linking their parents.

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MARK = { keep: '★', built: '✓', drop: '✗', new: '·' };

export function initMuse({ api, $ }) {
  const tile = $('tJ'), body = $('muse'), meta = $('muse-meta'), btn = $('muse-now');
  let data = null;
  const load = async () => { try { data = await api({ op: 'muse-list' }); draw(); } catch (e) { meta.textContent = e.message; } };
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = 'thinking…';
    try { const r = await api({ op: 'muse-now' }); if (r.turn && r.turn.skipped) meta.textContent = r.turn.skipped; } catch (e) { meta.textContent = e.message; }
    btn.disabled = false; btn.textContent = 'muse now'; load();
  };
  addEventListener('bz-muse', load);
  setInterval(() => { if (data) clock(); }, 15000);

  function clock() {
    const mins = Math.max(0, Math.round((data.nextAt - Date.now()) / 60000)), ideas = data.ideas;
    meta.textContent = `x3d.accret · ${ideas.length} ideas, ${ideas.filter((i) => i.kind === 'fusion').length} fusions, ${ideas.filter((i) => i.state === 'keep').length} kept · ${data.live ? `${data.model.split('/').pop()} · next in ~${mins} min while this page is open · ${data.lastHour}/${data.perHour} this hour` : 'no key: the muse does not run'}`;
  }
  function draw() {
    clock(); body.textContent = '';
    const big = tile.classList.contains('big');
    if (big && data.ideas.length) body.append(lineage(data.ideas));
    const row = el('div', 'mcards');
    if (!data.ideas.length) row.append(el('div', 'mempty', data.live ? 'The ledger is empty. The muse proposes its first idea within the half hour, or now with "muse now".' : 'No NVIDIA key in config.local.json: the muse needs the hosted model, and nothing is simulated.'));
    for (const i of [...data.ideas].reverse()) row.append(card(i));
    for (const r of data.refused.slice(-2).reverse()) { const c = el('div', 'mcard refused'); c.append(el('b', null, 'refused reply'), el('small', null, r.when.slice(11, 16) + ' · ' + r.model.split('/').pop()), el('p', null, r.errors.join('; '))); row.append(c); }
    body.append(row);
  }
  function card(i) {
    const c = el('div', 'mcard s-' + i.state + (i.kind === 'fusion' ? ' fusion' : ''));
    const h = el('div', 'mh'); h.append(el('code', null, i.id), el('span', 'mk', MARK[i.state]), el('i', 'sz', i.size)); c.append(h, el('b', null, i.title));
    if (i.builds_on.length) c.append(el('div', 'lin', (i.kind === 'fusion' ? '⨉ fuses ' : '↳ builds on ') + i.builds_on.join(' + ')));
    c.append(el('p', null, i.pitch));
    const ch = el('div', 'chips'); for (const t of i.touches) ch.append(el('i', 'chip', t)); c.append(ch);
    const d = el('details'), su = el('summary', null, 'witness · control · first step'); d.append(su, el('div', null, '◎ ' + i.witness), el('div', 'ctl', '⊘ ' + i.control), el('div', null, '→ ' + i.first_step), el('small', null, `why now: ${i.why_now}`)); c.append(d);
    if (i.children.length) c.append(el('div', 'lin', 'grew into ' + i.children.join(', ')));
    c.append(el('small', 'by', `${i.when.slice(5, 16).replace('T', ' ')} · ${i.scene} · ${i.model.split('/').pop()} · ${(i.ms / 1000).toFixed(1)} s`));
    const acts = el('div', 'macts');
    for (const [v, t] of [['keep', 'keep'], ['built', 'built'], ['drop', 'drop']]) { const b = el('button', 'tab' + (i.state === v ? ' on' : ''), t); b.onclick = async () => { try { await api({ op: 'muse-react', id: i.id, verdict: i.state === v ? 'new' : v }); } catch (e) { b.title = e.message; b.textContent = 'owner only'; return; } load(); }; acts.append(b); }
    c.append(acts);
    return c;
  }
  /** The ledger as a lineage graph: x = order proposed, fusions and builds drawn as arcs back to their parents. */
  function lineage(ideas) {
    const NS = 'http://www.w3.org/2000/svg', W = Math.max(400, ideas.length * 46 + 40), H = 92, s = (t, a, x) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); if (x != null) e.textContent = x; return e; };
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'mgraph', width: W, height: H }), pos = new Map(ideas.map((i, k) => [i.id, 24 + k * 46]));
    const col = { keep: '#e5b84b', built: '#4cc38a', drop: '#5a5f69', new: '#6cb6dc' };
    for (const i of ideas) for (const p of i.builds_on) if (pos.has(p)) { const x1 = pos.get(p), x2 = pos.get(i.id), m = (x1 + x2) / 2; svg.append(s('path', { d: `M${x1},52 Q${m},${52 - Math.min(44, (x2 - x1) / 2)} ${x2},52`, fill: 'none', stroke: i.kind === 'fusion' ? '#c78bdc' : '#6cb6dc88', 'stroke-width': i.kind === 'fusion' ? 1.6 : 1 })); }
    for (const i of ideas) { const x = pos.get(i.id); svg.append(s('circle', { cx: x, cy: 52, r: i.kind === 'fusion' ? 7 : 5, fill: col[i.state], stroke: '#0b0d11', 'stroke-width': 1.5 })); svg.append(s('text', { x, y: 74, 'text-anchor': 'middle', fill: '#9b978f', 'font-size': 8.5 }, i.id.slice(3))); const t = s('title', {}, `${i.id} ${i.title}`); svg.lastChild.previousSibling.append(t); }
    const wrap = el('div', 'mgwrap'); wrap.append(el('div', 'cap', 'lineage: each dot an idea in the order proposed; arcs to what it builds on; violet arcs are fusions. ★ kept · ✓ built · grey dropped'), svg); return wrap;
  }
  new MutationObserver(() => data && draw()).observe(tile, { attributes: true, attributeFilter: ['class'] });
  load();
}
