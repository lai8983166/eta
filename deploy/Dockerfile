# The eta host and its web, in one image.
#
# docker build -f deploy/Dockerfile -t eta .
# docker run -d --name eta -p 8787:8787 -v eta-data:/data eta
#
# Build context: the repository root. The host runs from source (nothing in apps/eta is
# compiled) and the web is built. The LLM gateway's CLIProxyAPI binary comes with
# `bun install`, as the platform package of `@cpajs/cpa-lite`.
ARG BUN_VERSION=1.4.3

FROM oven/bun:${BUN_VERSION} AS web
WORKDIR /repo
ARG TARGETARCH
# git fetches the nshm; gcc builds what Cargo runs here, clang and llvm-ar the C it compiles to wasm.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git gcc libc6-dev clang llvm \
  && rm -rf /var/lib/apt/lists/*
# nsh-directories is a Rust nshm: the page links its wasm build.
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN curl -fsSL --retry 3 https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path \
    --target wasm32-unknown-unknown
# The nsh .github/actions/setup-nsh pins.
RUN case "${TARGETARCH:-amd64}" in amd64) arch=x86_64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac \
  && archive="nsh-linux-$arch.tar.gz" \
  && url="https://github.com/longbridge/nsh/releases/download/v0.7.1/$archive" \
  && curl -fsSL --retry 3 "$url" -o "/tmp/$archive" \
  && curl -fsSL --retry 3 "$url.sha256" -o /tmp/nsh-checksum \
  && cd /tmp \
  && printf '%s  %s\n' "$(awk 'NR == 1 { print $1 }' nsh-checksum)" "$archive" | sha256sum -c - \
  && tar -xzf "$archive" \
  && test -x /tmp/nsh/bin/nsh
ENV PATH=/tmp/nsh/bin:$PATH
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts
RUN bun run --cwd apps/client package:web

FROM oven/bun:${BUN_VERSION}
# The sessions' tools run bash and git; curl is for the healthcheck.
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl git \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --production --ignore-scripts
COPY --from=web /repo/apps/client/dist/Eta /srv/web

# The host and the sessions' bash run as the image's unprivileged `bun` user (uid 1000). /data is
# created and owned by it *before* the VOLUME line, so a fresh named volume inherits that
# ownership; a bind mount or a volume made by an older (root) image has to be chowned once:
# `docker run --rm -u 0 --entrypoint chown -v eta-data:/data eta -R 1000:1000 /data`.
RUN mkdir /data && chown bun:bun /data

# The one volume: the database, the session files, the agents' workspaces, the artifacts, the
# provider config, the LLM gateway's credentials and the access token all live under it, inside
# `.eta` — the host writes to `$HOME/.eta` and HOME is /data here, so the volume's contents are
# `/data/.eta/…`. A volume from before this (files straight in /data) needs one move:
# `docker run --rm -v eta-data:/data alpine sh -c 'mkdir -p /data/.eta && mv /data/* /data/.eta'`
VOLUME /data
USER bun
ENV HOME=/data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD curl -fsS http://127.0.0.1:8787/up || exit 1

# Listening beyond loopback turns the token gate on; the token is created in the data directory
# on first start (`docker exec eta cat /data/access-token`). Flags after the image name are
# appended: `docker run eta --allow-origin https://eta.example.com`.
ENTRYPOINT ["bun", "apps/eta/src/main.ts", "--web-dir", "/srv/web", "--host", "0.0.0.0", "--port", "8787"]
