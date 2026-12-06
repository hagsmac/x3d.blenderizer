// Tile F: the scene as an OpenUSD stage, read with pxr (tools/usd_stage.py), shown the way USD people think about it:
//   stage  : the layer stack (strongest first), the prim tree, and per prim its applied schemas, which layers hold an
//            opinion on it, and each authored property's time samples and the layers it comes from
//   map    : X3D ⇄ USD, concept by concept, with this scene's counts on both sides: what carried, what has no home
//   .usda  : the text of any layer in the stack
// Every number here is read from the composed stage or counted in the X3D document; nothing is modelled in JavaScript.

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const count = (doc, tags) => tags.reduce((a, t) => a + (doc.match(new RegExp(`<${t}\\b`, 'g')) || []).length, 0);

/** X3D concept -> USD concept, with what this scene holds on each side. */
function conceptMap(full, st, usd) {
  // RigidBodyCollection holds a second copy of each collider's geometry: count the scene graph without it
  const doc = full.replace(/<RigidBodyCollection\b[\s\S]*?<\/RigidBodyCollection>/g, '');
  const useOf = (re) => [...doc.matchAll(/<(\w+)\b[^>]*\sUSE="/g)].filter((m) => re.test(m[1])).length;
  const c = st.counts, ty = (k) => c.types[k] || 0, sc = (k) => c.schemas[k] || 0, rep = (usd && usd.report) || {}, n = (usd && usd.notes) || {};
  const lights = ['DirectionalLight', 'PointLight', 'SpotLight'], interp = ['PositionInterpolator', 'OrientationInterpolator', 'ScalarInterpolator', 'ColorInterpolator', 'CoordinateInterpolator', 'NormalInterpolator', 'PositionInterpolator2D'];
  const sensors = ['TouchSensor', 'PlaneSensor', 'SphereSensor', 'CylinderSensor', 'ProximitySensor', 'VisibilitySensor', 'KeySensor', 'TransformSensor', 'CollisionSensor'];
  const logic = ['Script', 'BooleanFilter', 'BooleanToggle', 'BooleanTrigger', 'BooleanSequencer', 'IntegerSequencer', 'IntegerTrigger', 'TimeTrigger'];
  const prims = ['Box', 'Sphere', 'Cone', 'Cylinder'];
  const rows = [
    { x: 'Transform / Group', xn: count(doc, ['Transform', 'Group']), u: 'Xform', un: ty('Xform'), how: 'same tree; each DEF kept as customData x3d_DEF' },
    { x: 'Shape + mesh geometry', xn: count(doc, ['IndexedFaceSet', 'IndexedTriangleSet', 'TriangleSet', 'IndexedQuadSet']), u: 'Mesh', un: ty('Mesh'), how: n.facesToTriangles ? `the hub split ${n.facesToTriangles} IndexedFaceSet to triangles first (the translator takes triangles)` : 'one Mesh per Shape' },
    { x: 'Box / Sphere / Cone / Cylinder', xn: count(doc, prims), u: 'Cube / Sphere / Cone / Cylinder', un: ty('Cube') + ty('Sphere') + ty('Cone') + ty('Cylinder'), how: 'USD has the same four implicit shapes (Cube is sized by one edge, Box by three)' },
    { x: 'Material / PhysicalMaterial', xn: count(doc, ['Material', 'PhysicalMaterial', 'UnlitMaterial']), u: 'Material + UsdPreviewSurface', un: ty('Material') - (st.physics ? 1 : 0), how: 'one Material per look, bound with material:binding' },
    { x: 'lights', xn: count(doc, lights), u: 'UsdLux', un: sc('LightAPI'), how: 'DirectionalLight → DistantLight, PointLight → SphereLight, SpotLight → SphereLight + ShapingAPI' },
    { x: 'interpolators', xn: count(doc, interp), u: 'attribute timeSamples', un: c.timeSampled, how: 'X3D animates a field with an interpolator and two ROUTEs; USD stores the samples on the attribute itself', kind: 'shape' },
    { x: 'TimeSensor', xn: count(doc, ['TimeSensor']), u: 'stage clock', un: st.meta.endTimeCode != null ? 1 : 0, how: `USD has one clock per stage (${st.meta.startTimeCode ?? '–'}–${st.meta.endTimeCode ?? '–'} at ${st.meta.timeCodesPerSecond ?? '–'}/s); X3D runs any number of TimeSensors, started and stopped by events`, kind: 'shape' },
    { x: 'ROUTE', xn: count(doc, ['ROUTE']), u: '(no event graph)', un: 0, how: 'USD describes a scene; it does not run one. Routes that drive keyframes become samples; the rest have no home', kind: 'none' },
    { x: 'sensors', xn: count(doc, sensors), u: '(none)', un: 0, how: 'pointer, proximity and key input are the runtime\'s job in USD (Omniverse: OmniGraph, outside the file format)', kind: 'none' },
    { x: 'Script / sequencers / filters', xn: count(doc, logic), u: '(none)', un: 0, how: 'no executable logic in USD layers', kind: 'none' },
    { x: 'Switch', xn: count(doc, ['Switch']), u: 'variant set', un: c.variantSets, how: 'look alike, mean different things: a Switch flips while the scene runs; a variant is picked when the stage is composed', kind: 'shape' },
    { x: 'USE of a look (Appearance / Material)', xn: useOf(/^(Appearance|Material|PhysicalMaterial|UnlitMaterial|ImageTexture)$/), u: 'one Material, bound many times', un: c.materialBound, how: 'a shared look is one Material prim that many prims bind to', kind: 'shape' },
    { x: 'USE of geometry / subtrees', xn: useOf(/^(Shape|Transform|Group|IndexedFaceSet|IndexedTriangleSet|Box|Sphere|Cone|Cylinder|Inline)$/), u: 'instanceable / references', un: c.instanceable, how: 'USE shares one node; USD instancing shares a prototype the renderer may draw once' },
    { x: 'Inline', xn: count(doc, ['Inline']), u: 'references / payload', un: 0, how: 'an Inline adds a file; a USD reference adds a layer stack that can also be overridden from outside, and a payload can stay unloaded' },
    { x: 'PROTO / ExternProto', xn: count(doc, ['ProtoDeclare', 'ExternProtoDeclare']), u: 'class prims + inherits', un: rep.proto_classes || 0, how: 'a PROTO is a new node type with an interface; a USD class is a prim others inherit opinions from' },
    { x: 'Viewpoint', xn: count(doc, ['Viewpoint', 'OrthoViewpoint']), u: 'Camera', un: ty('Camera'), how: (n.stripped && n.stripped.Viewpoint) ? 'removed by the hub before translating: x3d.nVidia refuses viewing nodes' : 'UsdGeomCamera' },
    { x: 'RigidBodyPhysics', xn: count(full, ['RigidBody']), u: 'UsdPhysics', un: sc('PhysicsRigidBodyAPI') + (st.physics ? st.physics.check.bodies.filter((b) => b.fixed && b.colliders).length : 0), how: 'x3d.nVidia refuses it; the hub writes it as its own layer (RigidBodyAPI, MassAPI, CollisionAPI, a physics Material)', kind: st.physics ? 'hub' : '' },
    { x: 'GaussianSplats (X3D 4.1 draft)', xn: count(full, ['GaussianSplats']), u: 'ParticleField3DGaussianSplat', un: ty('ParticleField3DGaussianSplat'), how: 'field for field: positions, orientations (x y z w), linear scales, opacities 0..1, SH coefficients and degree. x3d.nVidia refuses it; the hub writes a binary layer from the SPZ', kind: st.splats ? 'hub' : '' },
    { x: 'HAnimHumanoid', xn: count(doc, ['HAnimHumanoid']), u: 'UsdSkel', un: ty('SkelRoot'), how: 'joints, skin weights and poses map; HAnim\'s named joint set has no USD counterpart' },
    { x: 'ParticleSystem', xn: count(doc, ['ParticleSystem']), u: 'Points / PointInstancer', un: ty('Points') + ty('PointInstancer'), how: 'USD stores particles, it does not emit them' },
    { x: 'meta / MetadataSet', xn: count(doc, ['meta', 'MetadataSet', 'MetadataString']), u: 'customLayerData / customData', un: 1, how: 'kept as layer metadata' },
  ];
  for (const r of rows) {
    r.status = r.kind === 'hub' ? 'hub' : !r.xn ? 'absent' : r.kind === 'none' ? 'no home' : r.un ? (r.kind === 'shape' ? 'reshaped' : 'carried') : 'lost';
  }
  const opinions = st.prims.reduce((a, p) => a + p.props.filter((q) => q.from.length > 1).length, 0);
  const composed = st.prims.filter((p) => p.specs.length > 1).length;
  const usdOnly = [
    { u: 'layer stack', un: st.layers.length, x: 'none: an Inline adds, it never overrides', how: `this stage: ${st.layers.map((l) => l.name.replace(/^[0-9a-f]{16,}/, '…')).join(' over ')}; ${composed} prims take opinions from more than one layer` },
    { u: 'opinion strength', un: opinions, x: 'none: one value per field', how: 'every property can be authored in many layers; the strongest wins and the rest stay readable (Property Stack)' },
    { u: 'applied API schemas', un: Object.values(c.schemas).reduce((a, b) => a + b, 0), x: 'components and profiles, per document', how: 'USD adds behaviour to an existing prim (RigidBodyAPI on an Xform); X3D adds new node types' },
    { u: 'units and up axis', un: 2, x: 'fixed by the spec: metres, +Y up', how: `stage says upAxis ${st.meta.upAxis}, ${st.meta.metersPerUnit} m per unit; read from the root layer only` },
    { u: 'payloads, purpose, kind', un: 0, x: 'Inline load=FALSE is the nearest', how: 'deferred loading, render/proxy/guide geometry and model hierarchy: none used here' },
  ];
  return { rows, usdOnly };
}

/** What muting one layer takes away, measured by pxr on the package (tools/usd_package.py): counts before and after. */
function muteLine(full, mu) {
  const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0), parts = [];
  const dp = mu.prims - full.prims; if (dp) parts.push(`${dp} prims`);
  const ds = sum(mu.schemas) - sum(full.schemas); if (ds) parts.push(`${ds} schemas`);
  const dt = mu.timeSampled - full.timeSampled; if (dt) parts.push(`${dt} animated attributes`);
  const da = mu.props - full.props; if (da) parts.push(`${da} authored properties`);
  const lostTypes = Object.keys(full.types).filter((t) => !(mu.types || {})[t]); if (lostTypes.length) parts.push('no ' + lostTypes.slice(0, 3).join(', '));
  return 'muted (pxr): ' + (parts.length ? parts.join(', ') : 'nothing changes: every opinion here is also held by another layer');
}

export function renderUsd(box, st, ctx) {
  const tabs = box.querySelector('#usd-tabs'), body = box.querySelector('#usd-body');
  let tab = ctx.tab || 'stage', sel = ctx.sel || (st.prims.find((p) => p.schemas.some((s) => s.startsWith('Physics')) && p.props.length) || st.prims[0] || {}).path, filter = '';
  const draw0 = () => draw();
  ctx.redraw = () => { if (tab === 'storm') draw(); };
  // OpenUSD's own renderer on x3d.nVidia's stage: three views, rendered headless by the hub and saved under cache/storm
  const storm = () => {
    const r = ctx.storm;
    if (!r) { body.append(el('div', 'cap', 'Hydra Storm is rendering this stage (headless, on Metal)…')); return; }
    if (!r.rendered) { body.append(el('div', 'cap', r.unavailable ? 'Not available on this host: ' + r.error + '. The stage, opinions, mapping and .usda tabs are unaffected.' : 'Storm could not render this stage: ' + (r.error || 'no image'))); return; }
    const row = el('div', 'stormrow');
    for (const v of r.views) { const f = el('figure', 'storm'); const im = new Image(); im.src = `/api/storm/${r.sha}/${v.file}`; im.alt = 'Hydra Storm render, ' + v.view; f.append(im, el('figcaption', null, `${v.view}${v.seconds != null ? ` at t = ${v.seconds} s (keyframes as timeSamples)` : ''} · ${v.ms} ms`)); row.append(f); }
    body.append(row, el('div', 'cap', `Rendered by ${r.via}, ${r.ms} ms in all${r.cache === 'hit' ? ' (saved earlier, served from cache/storm)' : ', saved under cache/storm'}. The camera is authored in the session layer only; the package is untouched. Storm draws what is IN the stage: what x3d.nVidia lost or the healer moved to the sidecar is not here, which is the point of looking.`));
  };
  const draw = () => {
    tabs.textContent = '';
    for (const [k, t] of [['stage', 'stage'], ['storm', 'Storm render'], ['opinions', 'opinions'], ['map', 'X3D ⇄ USD'], ['text', '.usda']]) { const b = el('button', 'tab' + (k === tab ? ' on' : ''), t); b.onclick = () => { tab = ctx.tab = k; draw(); }; tabs.append(b); }
    body.textContent = ''; body.className = 'usd-' + tab;
    if (tab === 'stage') stage(); else if (tab === 'storm') storm(); else if (tab === 'opinions') opinions(); else if (tab === 'map') map(); else text();
  };
  const layerUrl = (l) => (/\.physics\.usda$|\.stage\.usda$|\.splats\.usdc$/.test(l.name) ? '/api/usdlayer/' + l.name : '/api/usda/' + ctx.sha);
  function stage() {
    const left = el('div', 'usd-left'), right = el('div', 'usd-insp');
    const ls = el('div', 'layers'); ls.append(el('div', 'cap', `layer stack, strongest first · OpenUSD ${st.usd}`));
    st.layers.forEach((l, i) => {
      const r = el('div', 'layer'), a = el('a', null, l.name.replace(/^([0-9a-f]{8})[0-9a-f]+/, '$1…')); a.href = layerUrl(l); a.target = '_blank';
      r.append(el('span', 'n', String(i)), a, el('small', null, `${l.role} · ${l.primSpecs} prim specs, ${l.propertySpecs} property specs`)); ls.append(r);
      const mu = ctx.mute && ctx.full && ctx.mute.find((m) => m.layer === l.name);
      if (mu) r.append(el('small', 'mutewhat', muteLine(ctx.full, mu)));
    });
    const phys = st.layers.find((l) => /\.physics\.usda$/.test(l.name));
    if (phys) {
      const hit = st.prims.filter((p) => p.specs.includes(phys.name)), lose = hit.reduce((a, p) => a + p.schemas.filter((s) => s.startsWith('Physics')).length, 0);
      ls.append(el('small', 'mute', `Mute ${phys.name.replace(/^([0-9a-f]{8})[0-9a-f]+/, '$1…')} and ${hit.length} prims keep their geometry and keyframes but lose ${lose} physics schemas: each layer says one part of the scene.`));
    }
    const f = el('input'); f.placeholder = `filter ${st.prims.length} prims`; f.value = filter; f.oninput = () => { filter = f.value; tree(); };
    const tr = el('div', 'tree');
    const tree = () => {
      tr.textContent = ''; const q = filter.toLowerCase();
      for (const p of st.prims) {
        if (q && !p.path.toLowerCase().includes(q) && !p.type.toLowerCase().includes(q) && !p.schemas.join(' ').toLowerCase().includes(q)) continue;
        const d = p.path.split('/').length - 2, r = el('div', 'prim' + (p.path === sel ? ' on' : '') + (p.specs.length > 1 ? ' comp' : ''));
        r.style.paddingLeft = 4 + d * 10 + 'px'; r.append(el('span', 't', p.type), ' ', p.path.split('/').pop());
        for (const s of p.schemas.filter((s) => /^Physics|SkelBinding/.test(s))) r.append(el('i', 'chip', s.replace(/^Physics|API$/g, '')));
        r.title = p.path + (p.specs.length > 1 ? ' · composed from ' + p.specs.length + ' layers' : ''); r.onclick = () => { sel = ctx.sel = p.path; draw(); };
        tr.append(r);
      }
    };
    tree(); left.append(ls, f, tr);
    const p = st.prims.find((q) => q.path === sel);
    if (p) {
      right.append(el('div', 'path', p.path), el('div', 'ty', p.type + (p.x3d ? `  ←  X3D ${p.x3d.node || ''} DEF ${p.x3d.DEF || ''}` : '')));
      const ch = el('div', 'chips'); for (const s of p.schemas) ch.append(el('i', 'chip' + (s.startsWith('Physics') ? ' ph' : ''), s)); if (p.variantSets.length) ch.append(el('i', 'chip', 'variantSets: ' + p.variantSets.join(', '))); if (p.instanceable) ch.append(el('i', 'chip', 'instanceable')); right.append(ch);
      right.append(el('div', 'cap', 'opinions on this prim come from: ' + p.specs.map((s) => s.replace(/^([0-9a-f]{8})[0-9a-f]+/, '$1…')).join(' › ')));
      const t = el('table', 'props'), h = t.insertRow(); for (const k of ['property', 'type', 'samples', 'from (strongest first)']) h.append(el('th', null, k));
      for (const q of p.props) {
        const r = t.insertRow(); r.insertCell().textContent = q.name + (q.custom ? ' (custom)' : ''); r.insertCell().textContent = q.type;
        r.insertCell().textContent = q.samples ? String(q.samples) : (q.targets ? '→ ' + q.targets.join(', ') : '–'); r.insertCell().textContent = q.from.map((s) => s.replace(/^([0-9a-f]{8})[0-9a-f]+/, '$1…')).join(' › ');
        if (q.from.length > 1) r.className = 'stack'; if (q.samples) r.classList.add('ts');
      }
      if (!p.props.length) right.append(el('small', 'mute', 'no authored properties: everything here is a schema fallback'));
      else right.append(t);
    }
    body.append(left, right);
  }
  function opinions() {
    // prims down, layers across: a cell is filled where the layer holds a spec for the prim; the strongest is the bright one.
    // Read from the composed stage (Usd.Prim.GetPrimStack per prim), up to the 1,500 prims usd_stage.py lists.
    const L = st.layers.map((l) => l.name), short = (n) => n.replace(/^([0-9a-f]{8})[0-9a-f]+/, '$1…');
    const col = (n) => (/\.physics\.usda$/.test(n) ? '#e5b84b' : /\.splats\.usdc$/.test(n) ? '#c78bdc' : /\.stage\.usda$/.test(n) ? '#9b978f' : '#6cb6dc');
    const per = L.map((n) => st.prims.filter((p) => p.specs.includes(n)).length), wins = L.map((n) => st.prims.filter((p) => p.specs[0] === n).length);
    const multi = st.prims.filter((p) => p.specs.length > 1).length, stacked = st.prims.reduce((a, p) => a + p.props.filter((q) => q.from.length > 1).length, 0);
    const head = el('div', 'cap', `${st.prims.length} prims × ${L.length} layers · ${multi} prims composed from more than one layer · ${stacked} properties with opinions in more than one layer (the weaker ones stay readable)`);
    const leg = el('div', 'oplegend'); L.forEach((n, i) => { const k = el('span'); k.style.borderColor = col(n); k.textContent = `${i} ${short(n)} · specs on ${per[i]} prims · strongest on ${wins[i]}`; leg.append(k); });
    const wrap = el('div', 'opwrap'), cv = el('canvas', 'opmat'), tip = el('div', 'optip'); wrap.append(cv, tip);
    body.append(head, leg, wrap);
    const draw = () => {
      const W = wrap.clientWidth || 400, n = st.prims.length, cell = Math.max(2, Math.min(9, Math.floor(1800 / Math.max(1, n)))), lw = 26, d = Math.min(devicePixelRatio || 1, 2);
      const cols = Math.max(1, Math.floor((W - 4) / (lw * L.length + 10))), rows = Math.ceil(n / cols), H = rows * cell + 4;
      cv.width = W * d; cv.height = H * d; cv.style.width = W + 'px'; cv.style.height = H + 'px';
      const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
      st.prims.forEach((p, i) => {
        const c = Math.floor(i / rows), r = i % rows, x0 = 2 + c * (lw * L.length + 10), y = 2 + r * cell;
        L.forEach((nm, j) => { const at = p.specs.indexOf(nm); if (at < 0) { g.fillStyle = '#ffffff08'; } else { g.fillStyle = col(nm); g.globalAlpha = at === 0 ? 1 : 0.35; } g.fillRect(x0 + j * lw, y, lw - 2, Math.max(1, cell - 1)); g.globalAlpha = 1; });
        if (p.path === sel) { g.strokeStyle = '#fff'; g.strokeRect(x0 - 1, y - 0.5, lw * L.length, cell); }
      });
      cv.onmousemove = (e) => { const b = cv.getBoundingClientRect(), c = Math.floor((e.clientX - b.left - 2) / (lw * L.length + 10)), r = Math.floor((e.clientY - b.top - 2) / cell), p = st.prims[c * rows + r];
        if (!p) { tip.hidden = true; return; } tip.hidden = false; tip.textContent = `${p.type} ${p.path} · opinions: ${p.specs.map(short).join(' › ')}`; tip.style.left = (e.clientX - b.left + 12) + 'px'; tip.style.top = (e.clientY - b.top + 8) + 'px'; };
      cv.onmouseleave = () => { tip.hidden = true; };
      cv.onclick = (e) => { const b = cv.getBoundingClientRect(), c = Math.floor((e.clientX - b.left - 2) / (lw * L.length + 10)), r = Math.floor((e.clientY - b.top - 2) / cell), p = st.prims[c * rows + r]; if (p) { sel = ctx.sel = p.path; tab = ctx.tab = 'stage'; draw0(); } };
    };
    requestAnimationFrame(draw);
  }
  function map() {
    const { rows, usdOnly } = conceptMap(ctx.x3d, st, ctx.usd);
    const t = el('table', 'cmap'), h = t.insertRow(); for (const k of ['X3D', 'this scene', '', 'OpenUSD', 'this stage', 'how it maps']) h.append(el('th', null, k));
    for (const r of rows.filter((q) => q.xn || q.status === 'hub')) {
      const tr = t.insertRow(); tr.className = 's-' + r.status.replace(' ', '-');
      tr.insertCell().textContent = r.x; tr.insertCell().textContent = String(r.xn); const s = tr.insertCell(); s.append(el('i', 'st', r.status));
      tr.insertCell().textContent = r.u; tr.insertCell().textContent = String(r.un); tr.insertCell().textContent = r.how;
    }
    const absent = rows.filter((q) => !q.xn && q.status !== 'hub').map((q) => q.x);
    body.append(t, el('small', 'mute', `Not in this scene: ${absent.join(', ')}.`));
    const t2 = el('table', 'cmap'), h2 = t2.insertRow(); for (const k of ['OpenUSD has', 'this stage', 'X3D', 'what it buys']) h2.append(el('th', null, k));
    for (const r of usdOnly) { const tr = t2.insertRow(); tr.insertCell().textContent = r.u; tr.insertCell().textContent = String(r.un); tr.insertCell().textContent = r.x; tr.insertCell().textContent = r.how; }
    body.append(el('div', 'cap', 'the other way: what USD brings that X3D has no word for'), t2,
      el('small', 'mute', 'And what X3D brings that USD has no word for: the event graph (ROUTEs, sensors, Scripts), so an X3D file runs by itself; profiles and components as a conformance contract; geospatial nodes. carried: same idea, both sides. reshaped: same intent, different structure. no home: nothing in USD to hold it. hub: x3d.nVidia refuses it, the hub writes it.'));
  }
  async function text() {
    const pick = el('div', 'layers'); let cur = ctx.layer || (st.layers.find((l) => /\.physics\.usda$/.test(l.name)) || st.layers[st.layers.length - 1]).name;
    const pre = el('pre');
    for (const l of st.layers) { const b = el('button', 'tab' + (l.name === cur ? ' on' : ''), l.name.replace(/^([0-9a-f]{8})[0-9a-f]+/, '$1…')); b.onclick = () => { ctx.layer = l.name; draw(); }; pick.append(b); }
    body.append(pick, pre);
    const l = st.layers.find((q) => q.name === cur);
    if (/\.usdc$/.test(l.name)) { pre.textContent = `${l.name}: a binary crate layer (${(l.bytes / 1048576).toFixed(1)} MiB), not text. ${l.role}. ${l.primSpecs} prim specs, ${l.propertySpecs} property specs. Its prims are in the stage tab.`; return; }
    const t = await fetch(layerUrl(l)).then((r) => r.text());
    const lines = t.split('\n'); pre.textContent = lines.slice(0, 400).join('\n') + (lines.length > 400 ? `\n… ${lines.length - 400} more lines` : '');
  }
  draw();
}
