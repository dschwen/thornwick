# Headless Blender for the asset pipeline (DESIGN.md §13.2).
#   docker compose --profile tools run --rm blender            # build all assets
#   docker compose --profile tools run --rm blender blender -b -P <script.py>
FROM ubuntu:24.04
ARG BLENDER_VERSION=4.5.18
ARG BLENDER_SERIES=4.5
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 \
      libsm6 libice6 libgl1 libegl1 libglu1-mesa libx11-6 libxext6 libxcursor1 libxinerama1 libxrandr2 \
      libwayland-client0 libwayland-cursor0 libwayland-egl1 libdbus-1-3 libgomp1 \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL "https://download.blender.org/release/Blender${BLENDER_SERIES}/blender-${BLENDER_VERSION}-linux-x64.tar.xz" \
      | tar -xJ -C /opt \
    && ln -s /opt/blender-${BLENDER_VERSION}-linux-x64/blender /usr/local/bin/blender
# Same uid as the host user (ubuntu:24.04 ships "ubuntu" as 1000), so outputs stay writable.
USER 1000
WORKDIR /app
CMD ["blender", "-b", "--factory-startup", "--python-exit-code", "1", "-P", "tools/blender/build_assets.py", "--", "--out", "assets/models"]
