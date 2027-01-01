# Playwright with NVIDIA's graphics userspace (OpenGL/EGL/Vulkan), for measuring frame
# rates on a real GPU (DESIGN.md §20). Nothing is installed on the host.
#
# NVIDIA's userspace must match the host's kernel module exactly, and the Ubuntu archive
# only keeps the newest build, so the packages come from Launchpad's archive of every
# build. Pass the host's version and flavour:
#   dpkg -l | grep nvidia-kernel-common   →  e.g. 580.196.07-0ubuntu0.24.04.1, "-server"
# They are unpacked with `dpkg -x`, as their dependencies are the host's kernel packages.
FROM mcr.microsoft.com/playwright:v1.66.1-noble
ARG NVIDIA_BRANCH=580
ARG NVIDIA_FLAVOUR=-server
ARG NVIDIA_VERSION=580.196.07-0ubuntu0.24.04.1
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates libvulkan1 vulkan-tools mesa-utils libegl1 libgles2 libgbm1 \
 && rm -rf /var/lib/apt/lists/* \
 && cd /tmp \
 && for p in libnvidia-gl libnvidia-compute; do \
      curl -sSfL -o $p.deb "https://launchpad.net/ubuntu/+archive/primary/+files/${p}-${NVIDIA_BRANCH}${NVIDIA_FLAVOUR}_${NVIDIA_VERSION}_amd64.deb" \
      && dpkg -x $p.deb / && rm $p.deb; \
    done \
 && ldconfig
ENV NVIDIA_DRIVER_CAPABILITIES=all
