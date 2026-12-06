---
title: Blenderizer
emoji: 🧊
colorFrom: indigo
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
license: other
short_description: Real Blender, four X3D engines, USD and physics witnesses
---

# Blenderizer v2: live edition

A real Blender 5.3 (headless, in this container) builds geometry-node scenes and the X3D library; four engines draw what
it exports (X_ITE, Babylon through glTF, three.js, x3d.wgpu); x3d.nVidia turns it into OpenUSD; and witnesses grade each
step: the exporter against Blender's own render, the physics each scene claims, UsdPhysics twins read back by OpenUSD's
own parser and run in MuJoCo. Every number names its instrument; simulations are labelled.

Start with: **G15** (Chladni sand gathering on the nodal lines), **G19** (a tesseract turning in 4D), **G20** (Fuller's
geodesic dome as a truss, with a six-strut tensegrity in a UsdPhysics twin), and the **library** scenes with tile P.

What to know about this Space:
- **One Blender for everyone.** The scene and sliders are shared by every open page: if someone else changes the scene,
  yours follows. It is a room, not a private session.
- **Cold start.** The first export of each scene runs in Blender (seconds to a minute); results are cached until the
  Space restarts.
- **Both NVIDIA agents** (the scene agent and the muse that keeps the x3d.accret ledger) run when the owner adds the key as
  a Space secret; without it the agent runs in its scripted mode. Both stay inside hard hourly and daily caps that
  survive restarts. Code reload and the tripwire are never available from the public page.
- **What they record is kept.** The ledger (it starts from the 36 ideas committed with the code), the agent's log and
  budget, and saved tours are synced every two minutes to a private dataset (`HagsMac/blenderizer-data`) and restored on
  start. Exports, shots and USD are rebuilt from the scenes.
- **Not on this host:** Hydra Storm renders (they need a GPU context; on the Mac they run on Metal), Unity and X3D-Edit
  bridges, PhysX / Isaac Sim. The splat scenes G5, G10, G11 appear only when their `.spz` files are in the dataset's
  `splats/` folder (they are not redistributed in the code repo).

Owner setup (Space secrets, Settings → Variables and secrets):

| Secret | What for |
|---|---|
| `NVIDIA_API_KEY` | turns the agent and the muse live (or put a whole `config.local.json` in `BLENDERIZER_CONFIG`, caps included) |
| `HF_TOKEN` (write) | lets the Space keep the data above in the private dataset, which it creates itself |
| `BLENDERIZER_OWNER_TOKEN` | any long random string: saving tours and replays, and reacting to ledger ideas (keep / built / drop), is owner-only; open the Space once as `<space-url>/#owner=<that string>` to unlock it in your tab |

Source: https://github.com/hagsmac/x3d.blenderizer (MIT). Built with x3d-blender-io (GPL-3.0-or-later, shipped here as
an extension zip), x3d.nVidia, OpenUSD (pxr from Blender), MuJoCo (Apache-2.0), Blender (GPL). The project README is
`README-project.md`.
