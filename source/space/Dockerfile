# Blenderizer v2, live edition, for a Hugging Face Docker Space (CPU basic: 2 vCPU, 16 GB).
# One container: Blender 5.3 (headless, the link), the hub (Node, no npm packages), pxr from Blender's own Python with
# x3d.nVidia (USD) and MuJoCo. Build context: the folder space/build-space.sh assembles.
# ---- stage 1: x3d.wgpu's own X3D loader (x3d-view), the Rust reader witness 6 grades the document with -----------------
FROM rust:1-bookworm AS x3dview
ARG WGPU_REPO=https://github.com/hagopjay/x3d.wgpu.git
ARG WGPU_REF=dceb72b94e947eb8ca5838e3666890382261cd1f
RUN git init -q /src && cd /src && git remote add origin "$WGPU_REPO" \
    && git fetch -q --depth 1 origin "$WGPU_REF" && git checkout -q FETCH_HEAD \
    && cargo build --release --locked -p x3d-render --bin x3d-view && /src/target/release/x3d-view --help > /dev/null

# ---- stage 2: the Space ---------------------------------------------------------------------------------------------------
FROM node:22-bookworm-slim

ARG BLENDER_SERIES=5.3
ARG BLENDER_VERSION=5.3.0
ARG NVIDIA_REPO=https://github.com/hagsmac/x3d.nVidia.git
ARG NVIDIA_REF=fd01bda
ARG MUJOCO_VERSION=3.17.0

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils git xvfb xauth \
      libgl1 libegl1 libgl1-mesa-dri libglu1-mesa libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxext6 \
      libxkbcommon0 libxkbcommon-x11-0 libsm6 libice6 libwayland-client0 libwayland-cursor0 libwayland-egl1 libdbus-1-3 \
    && rm -rf /var/lib/apt/lists/*

# download.blender.org answers 403 to some automated clients (found 2026-12-06 from this Mac and on the Hub's builder), so
# a mirror is the fallback. The expected hash is pinned here, never read from the server the tarball came from: it is the
# one three mirrors (Berkeley, Clarkson, NLUUG) publish for blender-5.3.0-linux-x64.tar.xz. Change both when the version moves.
ARG BLENDER_SHA256=dacb8264197a3f7fda6001285a5a506fc97ee943881261c2c3bd63c882f22e05
RUN set -eu; f=blender-${BLENDER_VERSION}-linux-x64.tar.xz; ok=0; \
    for base in https://download.blender.org/release https://mirrors.ocf.berkeley.edu/blender/release https://mirror.clarkson.edu/blender/release; do \
      if curl -fsSL "$base/Blender${BLENDER_SERIES}/$f" -o /tmp/blender.tar.xz && echo "${BLENDER_SHA256}  /tmp/blender.tar.xz" | sha256sum -c -; then ok=1; break; fi; \
      echo "no good copy from $base, trying the next"; \
    done; \
    if [ "$ok" != 1 ]; then echo "Blender tarball not obtained with the pinned SHA-256" >&2; exit 1; fi; \
    tar -xJf /tmp/blender.tar.xz -C /opt && mv "/opt/blender-${BLENDER_VERSION}-linux-x64" /opt/blender && rm /tmp/blender.tar.xz

ENV BPY=/opt/blender/${BLENDER_SERIES}/python/bin/python3.13
RUN "$BPY" -m ensurepip && "$BPY" -m pip install --no-cache-dir lxml "mujoco==${MUJOCO_VERSION}" huggingface_hub

RUN git clone "$NVIDIA_REPO" /opt/x3d.nVidia && git -C /opt/x3d.nVidia checkout "$NVIDIA_REF"

# x3d.nVidia sits on x3d.loom's USD lane (formats/usd/x3dusd.py): only that folder, at the commit the witnesses ran against
ARG LOOM_REPO=https://github.com/hagsmac/x3d.loom.git
ARG LOOM_REF=51b62da008d674f238d2cad159984d715415fd92
RUN git init -q /opt/loom && cd /opt/loom && git remote add origin "$LOOM_REPO" && git sparse-checkout set formats/usd \
    && git fetch -q --depth 1 --filter=blob:none origin "$LOOM_REF" && git checkout -q FETCH_HEAD && test -f formats/usd/x3dusd.py

COPY --from=x3dview /src/target/release/x3d-view /opt/x3d-view

# Hugging Face runs the container as uid 1000, which is the image's "node" user
USER node
ENV HOME=/home/node
WORKDIR /home/node/app
COPY --chown=node:node . .
RUN /opt/blender/blender -b --command extension install-file -r user_default --enable space/x3d_blender_io.zip

RUN mkdir -p /home/node/data
# BLENDERIZER_ALLOW_AGENT=1: demo mode, the NVIDIA agent and the muse run when the owner's key is a Space secret (NVIDIA_API_KEY,
# or BLENDERIZER_CONFIG = config.local.json); HF_TOKEN (write) lets persist.py keep their data in a private dataset.
ENV BLENDERIZER_ALLOW_AGENT=1 BLENDERIZER_DATA=/home/node/data BLENDERIZER_X3D_VIEW=/opt/x3d-view \
    BLENDERIZER_HTTP_PORT=7860 BLENDERIZER_HOST=0.0.0.0 BLENDERIZER_PUBLIC=1 \
    BLENDERIZER_LIBS=/home/node/app/space-libs BLENDERIZER_NVIDIA_REPO=/opt/x3d.nVidia BLENDERIZER_LOOM=/opt/loom \
    BLENDERIZER_BLENDER=/opt/blender/blender BLENDERIZER_USD_PY=${BPY} BLENDERIZER_MUJOCO_PY=${BPY} \
    BLENDERIZER_PXR=/opt/blender/${BLENDER_SERIES}/python/lib/python3.13/site-packages
EXPOSE 7860
CMD ["sh", "space/start.sh"]
