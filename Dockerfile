# Linux-only image: a container on Docker Desktop (macOS, Windows) sees the
# Docker VM's traffic, not the host's. See README "Run with Docker (Linux)".
#
# No process in the container is root. Capture rights come from file
# capabilities on dumpcap, so the container must be started with
#   --network host --cap-drop ALL --cap-add NET_RAW --cap-add NET_ADMIN

# The build stage runs on the builder's own architecture: dist/ is static
# files, so a multi-arch build only emulates the runtime stage.
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c

# tshark brings dumpcap and setcap (wireshark-common depends on libcap2-bin).
# Debian installs dumpcap without capture rights unless debconf is answered,
# so grant them here. iproute2 is for `ip route`, which the server uses to find
# the default interface. traceroute backs the Traceroute button; its default
# UDP method needs no capability.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tshark iproute2 traceroute \
 && rm -rf /var/lib/apt/lists/* \
 && setcap cap_net_raw,cap_net_admin+eip /usr/bin/dumpcap

WORKDIR /app
# Root-owned, so the node user cannot change the code it runs.
COPY package.json package-lock.json ./
# The browser libraries are already bundled into dist/; the server imports none
# of them. Removing them saves about 250 MB. A package missing from this list
# only costs size, and a server dependency is never on it.
RUN npm ci --omit=dev \
 && npm uninstall --no-save --omit=dev \
      @radix-ui/react-dialog @radix-ui/react-select @radix-ui/react-slot \
      class-variance-authority clsx lucide-react maplibre-gl react react-dom \
      react-globe.gl tailwind-merge three zustand \
 && npm cache clean --force
COPY server ./server
# The server imports src/types.ts and three files from src/lib.
COPY src ./src
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/netport-entrypoint
# dist/ belongs to node only because the server warns about a root-owned dist/
# (a leftover of building under sudo). --read-only makes all of it immutable.
COPY --from=build --chown=node:node /app/dist ./dist

ENV NODE_ENV=production SERVE_DIST=1
# Documentary: with --network host the server binds the host's 127.0.0.1.
EXPOSE 8080 8090

LABEL org.opencontainers.image.source="https://github.com/atahan99/Netport-Radar" \
      org.opencontainers.image.description="Read-only local network monitor. Linux hosts only; runs as uid 1000 with NET_RAW and NET_ADMIN." \
      org.opencontainers.image.licenses="MIT"

USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Checks the capabilities, then execs `node --import tsx server/index.ts`.
ENTRYPOINT ["netport-entrypoint"]
