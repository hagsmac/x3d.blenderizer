# Blenderizer v2, live edition, for a Hugging Face Docker Space (CPU basic: 2 vCPU, 16 GB).
# One container: Blender 5.3 (headless, the link), the hub (Node, no npm packages), pxr from Blender's own Python with
# x3d.nVidia (USD) and MuJoCo. Build context: the folder space/build-space.sh assembles.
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

# download.blender.org answers 403 to some automated clients (found 2026-12-06 from this Mac, and on the Hub's builder):
# fall back to a mirror, and check the tarball against the release's published SHA-256 either way
RUN set -e; f=blender-${BLENDER_VERSION}-linux-x64.tar.xz; \
    for base in https://download.blender.org/release https://mirrors.ocf.berkeley.edu/blender/release; do \
      curl -fsSL "$base/Blender${BLENDER_SERIES}/$f" -o /tmp/blender.tar.xz && \
      curl -fsSL "$base/Blender${BLENDER_SERIES}/blender-${BLENDER_VERSION}.sha256" -o /tmp/blender.sha256 && break; \
      echo "download from $base failed, trying the next"; \
    done; \
    want=$(grep "$f" /tmp/blender.sha256 | cut -d' ' -f1); have=$(sha256sum /tmp/blender.tar.xz | cut -d' ' -f1); \
    echo "sha256 want=$want have=$have"; test -n "$want" && test "$want" = "$have"; \
    tar -xJf /tmp/blender.tar.xz -C /opt && mv "/opt/blender-${BLENDER_VERSION}-linux-x64" /opt/blender && rm /tmp/blender.tar.xz

ENV BPY=/opt/blender/${BLENDER_SERIES}/python/bin/python3.13
RUN "$BPY" -m ensurepip && "$BPY" -m pip install --no-cache-dir lxml "mujoco==${MUJOCO_VERSION}"

RUN git clone "$NVIDIA_REPO" /opt/x3d.nVidia && git -C /opt/x3d.nVidia checkout "$NVIDIA_REF"

# Hugging Face runs the container as uid 1000, which is the image's "node" user
USER node
ENV HOME=/home/node
WORKDIR /home/node/app
COPY --chown=node:node . .
RUN /opt/blender/blender -b --command extension install-file -r user_default --enable space/x3d_blender_io.zip

ENV BLENDERIZER_HTTP_PORT=7860 BLENDERIZER_HOST=0.0.0.0 BLENDERIZER_PUBLIC=1 \
    BLENDERIZER_LIBS=/home/node/app/space-libs BLENDERIZER_NVIDIA_REPO=/opt/x3d.nVidia \
    BLENDERIZER_BLENDER=/opt/blender/blender BLENDERIZER_USD_PY=${BPY} BLENDERIZER_MUJOCO_PY=${BPY} \
    BLENDERIZER_PXR=/opt/blender/${BLENDER_SERIES}/python/lib/python3.13/site-packages
EXPOSE 7860
CMD ["sh", "space/start.sh"]
