# syntax=docker/dockerfile:1
#
# The scraper agent as a container: a real Chromium (Electron) drawing into a
# virtual X display that you can watch and drive over VNC.
#
# One image, several processes, each run as its own container of the same pod
# (Kubernetes sidecars), so nothing here needs a process supervisor:
#   Xvfb :99          virtual framebuffer: the "screen" the windows draw on
#   openbox           window manager: lets you move/raise/close windows over VNC
#   x11vnc            serves that screen over VNC (5901), plain and over WebSocket
#   nginx             serves noVNC, a VNC client in the browser, on 6080, and
#                     passes its WebSocket on to x11vnc (novnc-nginx.conf)
#   electron          the agent itself (default CMD)
# They share the X socket through a /tmp volume, so DISPLAY=:99 works in each.
#
# noVNC, the browser VNC client: plain static files, fetched from the release
# tag and checked against a pinned checksum (a tag can be moved, the hash
# can't). To upgrade: new version in the URL, new sha256 of that tarball.
# This stage only holds the download; the final image keeps none of it.
FROM scratch AS novnc-release
ADD --checksum=sha256:b1003a11b6e6e8d8f7f5e5586daae7f8ca651d8aee0aa155ff9ac841c48f52c6 \
    https://github.com/novnc/noVNC/archive/refs/tags/v1.7.0.tar.gz /novnc.tar.gz

# Debian (glibc) rather than Alpine: Electron's prebuilt binary links against glibc.
FROM node:24-bookworm-slim

# Display stack + the shared libraries Electron's Chromium loads at runtime.
# No GPU in the pod: Chromium falls back to software rendering (SwiftShader).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      tini xvfb x11vnc openbox nginx \
      libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgtk-3-0 \
      libgbm1 libasound2 libxss1 libxshmfence1 libxkbcommon0 libxcomposite1 \
      libxdamage1 libxrandr2 libxtst6 libpango-1.0-0 libcairo2 libsecret-1-0 \
      fonts-liberation fonts-dejavu-core fonts-noto-color-emoji ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Only the parts a browser loads (and the licence). nginx serves them and
# passes /websockify on to x11vnc, which speaks VNC over WebSocket itself: no
# websockify, so no Python in the image.
RUN --mount=type=bind,from=novnc-release,source=/novnc.tar.gz,target=/tmp/novnc.tar.gz \
    mkdir /opt/novnc \
 && tar -xzf /tmp/novnc.tar.gz -C /opt/novnc --strip-components=1 \
      noVNC-1.7.0/app noVNC-1.7.0/core noVNC-1.7.0/vendor noVNC-1.7.0/vnc.html \
      noVNC-1.7.0/mandatory.json noVNC-1.7.0/package.json noVNC-1.7.0/LICENSE.txt
# Page and WebSocket share one origin, so noVNC needs no host or port. Just
# connect at once, reconnect, and scale to the window. A URL parameter still
# wins, e.g. /?view_only=1.
COPY <<'EOF' /opt/novnc/defaults.json
{ "autoconnect": true, "reconnect": true, "resize": "scale" }
EOF
COPY novnc-nginx.conf /etc/nginx/novnc.conf

WORKDIR /app

# Dependencies first so this layer is cached until package*.json change.
# Electron is a devDependency. `npm ci` brings only its launcher: the Chromium
# build is fetched by install-electron (checked against the checksums in the
# package), or else at the first start, which can't write to /app in the pod.
# The zip it leaves in the cache would be another 100 MB of this layer.
COPY package.json package-lock.json ./
RUN npm ci \
 && node_modules/.bin/install-electron \
 && rm -rf /root/.cache/electron \
 && npm cache clean --force

COPY . .
# The agent writes its debug dump to /app/out; everything else stays root-owned.
RUN mkdir -p out && chown node:node out

# The image's built-in unprivileged user (uid 1000).
USER node
ENV DISPLAY=:99 \
    # Electron puts userData (profile + agent-config.json) under XDG_CONFIG_HOME:
    # mount a persistent volume at /data so the site's "you are human" state
    # (cf_clearance, the saved PHP session) survives restarts.
    XDG_CONFIG_HOME=/data/config

# tini as PID 1 (what `docker run --init` does). The kernel gives PID 1 no
# default signal handling, and every orphaned process is re-parented to it. tini
# forwards SIGTERM to the agent (which saves its profile and quits) and reaps
# whatever Chromium's helper processes leave behind, so no zombies pile up.
ENTRYPOINT ["/usr/bin/tini", "--"]

# --no-sandbox: Chromium's own sandbox needs unprivileged user namespaces, which
# both the pod's seccomp profile and Ubuntu's AppArmor policy forbid. The
# container (non-root, no capabilities, seccomp, AppArmor) is the sandbox here.
CMD ["/app/node_modules/.bin/electron", "/app", "--no-sandbox"]
