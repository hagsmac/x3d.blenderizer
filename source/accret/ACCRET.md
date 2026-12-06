# x3d.accret

Ideas from the Blenderizer muse, accreted. Generated from `ideas.jsonl` (schema x3d.accret/1, append-only); do not edit by hand.
Model output: proposals, not facts. 5 ideas, 0 fusions, 4 kept.

### AC-0005 · USD Physics Round-trip Witness with Energy-Drift Control  `★ kept` `M`
Builds on AC-0004. Tile F exports X3D RigidBodyPhysics to UsdPhysics (witness 18 passes 14/14), but nothing checks that simulating the USD scene in Isaac Sim and reading back transform streams yields the same trajectories. This witness closes the loop: X3D physics → USD → Isaac Sim → X3D compare. The control injects a 1 % mass error on one body in the USD layer; the witness must flag the resulting energy drift (> 0.5 % over 120 frames) or the receipt is void.

- first step: Add kit/witnesses/usd_physics_roundtrip.py that loads the USD stage from tile F, runs 120 frames in Isaac Sim headless (local), writes transform CSV, and compares against Blender's Bullet CSV using energy-drift metric.
- witness: Energy drift ≤ 0.5 % over 120 frames; max position RMSE ≤ 2 cm; transform CSV schema matches x3d.xray evidence ledger.
- failing control: Multiply mass of first dynamic body by 1.01 in the USD stage before simulation; witness must report drift > 0.5 % and fail the receipt.
- touches: usd, physics, referee, bridges, loom, xray, agent · proposed 2026-12-06 08:21 on L:large/lorenz-butterfly by nvidia/nemotron-3-ultra-550b-a55b

### AC-0004 · USD → X3D Round-trip Witness (tile F → A)  `★ kept` `M`
Builds on AC-0001. The USD hinge (tile F) exports X3D→USD and is validated by USD validators (witness 10), but nothing checks that the USD layer can be read back into X3D/Blender with geometry and PBR fidelity. This witness closes the loop: export current scene to USD, re-import via x3d.nVidia USD→X3D, diff mesh counts, transform trees, and PhysicalMaterial params against the original X3D. A failing control flips winding order in the USD mesh prim to force a normal inversion the diff must catch.

- first step: Add scripts/usd_roundtrip_witness.py that USD-exports the active scene, re-imports via x3d.nVidia, and emits a JSON diff; register as witness 22 in loom/witnesses.json
- witness: Mesh count, transform hierarchy, and PhysicalMaterial baseColor/roughness/metalness match within tolerance after round-trip
- failing control: Inject a USD mesh with reversed winding order before re-import; witness must report normal deviation > 0.9 cosine distance
- touches: usd, blender, loom, referee, x3d · proposed 2026-12-06 07:13 on L:large/lorenz-butterfly by nvidia/nemotron-3-ultra-550b-a55b
- grew into: AC-0005

### AC-0003 · Three.js Splat Witness with SH-Degree Perturbation Control  `★ kept` `M`
Builds on AC-0001, AC-0002. Three.js now renders G5/G10/G11 splats (roadmap #3) but lacks a Loom witness. Add a witness that snapshots Three.js canvas pixels and compares a perceptual hash against a golden reference per scene. The failing control re-exports the scene with SH degree clamped to 0 (constant color) — the hash must change visibly, proving the witness catches SH truncation bugs.

- first step: Add `witnesses/threejs_splat_witness.mjs` that loads `page/splats3.mjs`, renders G5/G10/G11, snapshots canvas, computes pHash, compares to `golden/threejs_splat/<scene>.hash.json`.
- witness: Run headless (Playwright) per scene: render → pHash → assert distance ≤ 5 from golden hash. Fails if Three.js crashes, canvas blank, or hash drifts.
- failing control: Re-export scene with `SHDegreeMax: 0` in GaussianSplats node → re-run witness → hash distance must exceed threshold (e.g., > 50), proving SH contribution is detected.
- touches: x3d, loom, threejs, splats, referee, demo · proposed 2026-12-06 03:18 on L:large/fourier-scribe by nvidia/nemotron-3-ultra-550b-a55b

### AC-0002 · Babylon Splat Witness with Perturbation Control  `★ kept` `S`
Builds on AC-0001. Babylon renders G5/G10/G11 splats today but has no Loom witness. Add a witness that snapshots Babylon's canvas and compares a perceptual hash against a golden reference. The failing control injects a 1-pixel UV jitter into the splat vertex shader via a Babylon `onBeforeCompile` hook — the witness must catch the hash shift. This closes the splat-agreement triangle (X_ITE, x3d.wgpu, Babylon) so the referee can grade 15c with three-engine quorum.

- first step: Create `witnesses/babylon_splat_witness.mjs` that loads `page/scenes/G5.x3d` in Babylon, renders one frame, computes pHash of canvas, and asserts equality with `golden/G5_babylon.phash`.
- witness: Run `node witnesses/babylon_splat_witness.mjs --scene G5` — exits 0 only if pHash matches golden reference within Hamming distance ≤ 3.
- failing control: Set `BABYLON_SPLAT_JITTER=1` env var; witness re-runs with vertex shader UV perturbation and must exit non-zero (hash drift ≥ 8).
- touches: x3d, loom, babylon, referee, splats, demo · proposed 2026-12-06 01:04 on G11 by nvidia/nemotron-3-ultra-550b-a55b
- grew into: AC-0003

### AC-0001 · X_ITE Gaussian Splat Witness with Failing Control  `✓ built` `S`
Add a Loom witness that X_ITE actually renders GaussianSplats (G5, G10, G11) by comparing its canvas pixels against a known-good reference hash. The failing control swaps the splat node for a dummy Box — the witness must fail (hash mismatch), proving it's not just checking node presence. This unlocks roadmap #2 (splat agreement across engines) with a real, automated gate.

- first step: Create kit/witnesses/splat-render-xite.mjs that loads scene G5 in X_ITE headless, captures canvas after 2s settle, computes perceptual hash, compares to checked-in reference hash.
- witness: kit/witnesses/splat-render-xite.mjs passes (hash matches reference for G5, G10, G11).
- failing control: Swap GaussianSplats node for a Box in a temp copy of G5; run witness — it must fail with hash mismatch.
- touches: x3d, loom, xite, referee, splats · proposed 2026-12-06 00:38 on G11 by nvidia/nemotron-3-ultra-550b-a55b
- grew into: AC-0002, AC-0003, AC-0004
