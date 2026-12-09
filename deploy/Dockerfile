# TR-DEP-001, TR-DEP-003: controlled acceptance images; distribution gates remain open.
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@11.19.0
WORKDIR /workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .pnpmfile.mjs tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY packages/data/package.json ./packages/data/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/platform/package.json ./packages/platform/package.json
COPY packages/connectors-jira/package.json ./packages/connectors-jira/package.json
COPY packages/operations/package.json ./packages/operations/package.json
COPY packages/reporting/package.json ./packages/reporting/package.json
RUN pnpm install --frozen-lockfile
COPY apps ./apps
COPY packages ./packages
RUN pnpm build
RUN pnpm --filter @pdaa/api deploy --prod /out/api && pnpm --filter @pdaa/worker deploy --prod /out/worker
RUN pnpm --filter @pdaa/operations deploy --prod /out/operations
COPY scripts/inspect-runtime.mjs ./scripts/inspect-runtime.mjs
RUN node scripts/inspect-runtime.mjs /out/api && node scripts/inspect-runtime.mjs /out/worker
RUN node scripts/inspect-runtime.mjs /out/operations

# AC-MNT-004: authenticate only the pinned original source files in a build stage.
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS node-notice-build
WORKDIR /collector
COPY scripts/package-node-notices.mjs ./scripts/package-node-notices.mjs
COPY scripts/distribution/evidence.mjs scripts/distribution/node-components.mjs scripts/distribution/node-components.json scripts/distribution/node-supplemental.mjs scripts/distribution/node-supplemental.json ./scripts/distribution/
RUN node scripts/package-node-notices.mjs fetch /node-sources
RUN --network=none node scripts/package-node-notices.mjs package /node-sources /out-node-notices

# Only original notices and the source index leave the build stage.
FROM scratch AS node-notices
COPY --from=node-notice-build /out-node-notices/ /

# Bookworm security updates for the shipped Linux amd64 application images.
FROM scratch AS bookworm-security-packages
ADD --checksum=sha256:292f3899f35d62b04d97a519d099ed474bcf8208b4c2a367a80ed577810c2064 https://deb.debian.org/debian-security/pool/updates/main/g/glibc/libc6_2.36-9+deb12u15_amd64.deb /packages/
ADD --checksum=sha256:3459e7cff90df2252857d38839cd19260b770e92dacca5696a8be4833a726a5f https://deb.debian.org/debian-security/pool/updates/main/g/glibc/libc-bin_2.36-9+deb12u15_amd64.deb /packages/
ADD --checksum=sha256:2cc3411d70739d7f09ee8f1dd145903320294e36bf6bda3cb56dd25eb9a8505f https://deb.debian.org/debian-security/pool/updates/main/p/pam/libpam0g_1.5.2-6+deb12u3_amd64.deb /packages/
ADD --checksum=sha256:70df6c0f65623896680c3b1199b980fdac9f2274bdfcb24685eca1100644db1d https://deb.debian.org/debian-security/pool/updates/main/p/pam/libpam-modules_1.5.2-6+deb12u3_amd64.deb /packages/
ADD --checksum=sha256:085074025fc11242d320d0aea861f614e075cf80a273024666b950ffe0411f51 https://deb.debian.org/debian-security/pool/updates/main/p/pam/libpam-modules-bin_1.5.2-6+deb12u3_amd64.deb /packages/
ADD --checksum=sha256:7781327aaebee1fc215eeb280385385122a424b964169ca48763f26390aba509 https://deb.debian.org/debian-security/pool/updates/main/p/pam/libpam-runtime_1.5.2-6+deb12u3_all.deb /packages/
ADD --checksum=sha256:ad9f1ea0537a32c9eaecc619563a9db596a5dee33afce8393b1083f22d301e1d https://deb.debian.org/debian-security/pool/updates/main/z/zlib/zlib1g_1.2.13.dfsg-1+deb12u1_amd64.deb /packages/
ADD --checksum=sha256:2bb15378c26a9f49594838ce8cfa060716db686ad5c2f19948544885d4c1e4f0 https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/bsdutils_2.38.1-5+deb12u4_amd64.deb /packages/
ADD --checksum=sha256:20d0e4391f05a7223e446cc119ef32d5c94c8de0428ce670f46596bf21f7cc32 https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/libblkid1_2.38.1-5+deb12u4_amd64.deb /packages/
ADD --checksum=sha256:95d66e64efcc91e3fb727d566e6e2c5d4eff03384bf9d18ccd64b21488e4d0cb https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/libmount1_2.38.1-5+deb12u4_amd64.deb /packages/
ADD --checksum=sha256:ddfca769625cfe74ff5f5ee7382caba0c9818e5a207b8cf36f6a242b537a806e https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/libsmartcols1_2.38.1-5+deb12u4_amd64.deb /packages/
ADD --checksum=sha256:315500f13c5e74bffd953a7aa4ee5a524dfc3e01f385556953f68eac2f5d13eb https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/libuuid1_2.38.1-5+deb12u4_amd64.deb /packages/
ADD --checksum=sha256:ffb73d361b2761e273051eac749c924740f5c8023d2fefa18382ebc3be05f823 https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/mount_2.38.1-5+deb12u4_amd64.deb /packages/
ADD --checksum=sha256:8ebae6da0fee123e5204defcf0726459b8b7780eebe51a2d9c0c7d7389674485 https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/util-linux_2.38.1-5+deb12u4_amd64.deb /packages/
ADD --checksum=sha256:21b3b3e3cab69fa0eb0a0d7ff77845b66e0fc3aa7a685c289ad003e8077b0178 https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/util-linux-extra_2.38.1-5+deb12u4_amd64.deb /packages/

# The PostgreSQL base also ships libfdisk1.
FROM bookworm-security-packages AS bookworm-database-security-packages
ADD --checksum=sha256:ac1ae9f844ef59bd7de6ff69713a470cd4302fcc1d81f4627b67ef5f49c1239c https://deb.debian.org/debian-security/pool/updates/main/g/glibc/libc-l10n_2.36-9+deb12u15_all.deb /packages/
ADD --checksum=sha256:f24a52d8e6332061c23b5205442b42273a986720ca47edbefa782ffde715496f https://deb.debian.org/debian-security/pool/updates/main/g/glibc/locales_2.36-9+deb12u15_all.deb /packages/
ADD --checksum=sha256:e521ed34cab199714db48d40b9bd208adc30aa7812f0d1d1f19738f8ff5444e9 https://deb.debian.org/debian-security/pool/updates/main/u/util-linux/libfdisk1_2.38.1-5+deb12u4_amd64.deb /packages/

FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS runtime-files
RUN --network=none --mount=type=bind,from=bookworm-security-packages,source=/packages,target=/security-packages \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --no-remove /security-packages/*.deb
# These package managers are build tools. Keep Node's /usr/local/LICENSE intact.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v1.22.22 && \
    rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
          /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/pnpm /usr/local/bin/pnpx
COPY --from=node-notices / /usr/local/share/doc/node/supplements/

# Keep replaced packages and removed tools out of the customer API/worker layers.
FROM scratch AS runtime
COPY --from=runtime-files / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENV NODE_VERSION=24.22.3
ENV NODE_ENV=production
USER node
WORKDIR /app
ENTRYPOINT ["docker-entrypoint.sh"]

FROM runtime AS api
COPY --from=build --chown=node:node /out/api ./
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s CMD ["node", "-e", "fetch('http://127.0.0.1:3001/api/health/ready',{signal:AbortSignal.timeout(4000)}).then(r=>{process.exitCode=r.ok?0:1}).catch(()=>{process.exitCode=1})"]
CMD ["node", "dist/main.js"]

# EXEC-045: compile the peer check in a separate pinned, offline build stage.
FROM gcc:14.3.0-bookworm@sha256:5e927c284bf55a7dc796262e311a0703344f62f41f5621eb56843111b1d37e15 AS xlsx-bridge-build
WORKDIR /bridge
COPY deploy/xlsx-isolation/peer-bridge.c ./
RUN --network=none gcc -std=c17 -O2 -Wall -Wextra -Werror -fPIE -pie \
    -fstack-protector-strong -D_FORTIFY_SOURCE=2 -Wl,-z,relro,-z,now \
    peer-bridge.c -o pdaa-xlsx-peer-bridge

FROM api AS api-xlsx
COPY --from=xlsx-bridge-build --chown=0:0 --chmod=0555 /bridge/pdaa-xlsx-peer-bridge /usr/local/libexec/pdaa-xlsx-peer-bridge

# Disposable XLSX owner fixture. This test target has no browser dependencies.
FROM build AS xlsx-proof
COPY scripts/acceptance/common.mjs scripts/acceptance/prepare.mjs scripts/acceptance/prepare-customer.mjs scripts/acceptance/xlsx-source-genesis.mjs scripts/acceptance/xlsx-customer-proof.mjs ./scripts/acceptance/
COPY scripts/acceptance/canonical-projects.mjs scripts/acceptance/golden-source-observations.mjs ./scripts/acceptance/
CMD ["node", "scripts/acceptance/xlsx-customer-proof.mjs"]

FROM runtime AS worker
COPY --from=build --chown=node:node /out/worker ./
HEALTHCHECK --interval=10s --timeout=5s CMD ["node", "-e", "process.kill(1,0)"]
CMD ["node", "dist/main.js"]

# Build the published gosu 1.20 source with the reviewed Go toolchain.
FROM golang:1.26.11-alpine3.23@sha256:23f198931d4bd83b4f5a613bd75656257ae8bf832dcbc2db80e1050b5219ca2a AS go-toolchain
FROM go-toolchain AS database-gosu
ENV GOTOOLCHAIN=local CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOAMD64=v1 GOBIN=/out
ENV GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
RUN go install -trimpath -ldflags '-d -w' github.com/tianon/gosu@v0.0.0-20261025094355-29b939aa5bd4

# Apply the same reviewed Bookworm packages to the server and operations clients.
FROM pgvector/pgvector:0.8.7-pg17-bookworm@sha256:b513c48566e4777cd3370451400000c78eda6a08131d68f4c31d4a76f27bd8fd AS database-files
RUN --network=none --mount=type=bind,from=bookworm-database-security-packages,source=/packages,target=/security-packages \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --no-remove /security-packages/*.deb

# PostgreSQL and the backup clients do not use the upstream image's GnuPG mail tooling.
RUN --network=none DEBIAN_FRONTEND=noninteractive apt-get purge -y \
    gnupg gpg gpg-wks-client gpg-wks-server libsqlite3-0

FROM database-files AS database-runtime-files
COPY --from=database-gosu /out/gosu /usr/local/bin/gosu

# Keep the vendor runtime settings and omit replaced package bytes from the layers.
FROM scratch AS database
COPY --from=database-runtime-files / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/17/bin
ENV GOSU_VERSION=1.20 LANG=en_US.utf8 PG_MAJOR=17 PG_VERSION=17.12-1.pgdg12+1 PGDATA=/var/lib/postgresql/data
EXPOSE 5432
VOLUME ["/var/lib/postgresql/data"]
STOPSIGNAL SIGINT
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["postgres"]

# Operations use the pinned database's client tools for remote backup and restore.
FROM database-files AS operations-files
RUN --network=none DEBIAN_FRONTEND=noninteractive apt-get purge -y \
    postgresql-17 postgresql-common libllvm19 libxml2 libxslt1.1 libicu72 libz3-4 && \
    rm -f /usr/local/bin/gosu /usr/local/bin/docker-entrypoint.sh \
          /usr/lib/postgresql/17/lib/vector.so /usr/lib/postgresql/17/lib/bitcode/vector.index.bc \
          /usr/share/postgresql/17/extension/vector.control /usr/share/postgresql/17/extension/vector--*.sql && \
    rm -rf /usr/include/postgresql/17/server/extension/vector \
           /usr/lib/postgresql/17/lib/bitcode/vector /usr/share/doc/pgvector

# Copy the client-only filesystem into the distributed layers.
FROM scratch AS operations
COPY --from=operations-files / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/postgresql/17/bin
ENV LANG=en_US.utf8 PG_MAJOR=17 PG_VERSION=17.12-1.pgdg12+1
STOPSIGNAL SIGINT
COPY --from=runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=runtime /usr/local/LICENSE /usr/local/share/doc/node/LICENSE
COPY --from=runtime /usr/local/share/doc/node/supplements/ /usr/local/share/doc/node/supplements/
WORKDIR /app
COPY --from=build --chown=1000:1000 /out/operations ./
COPY --chown=1000:1000 packages/data/prisma/migrations ./migrations
RUN node --version && pg_dump --version && pg_restore --version && psql --version
USER 1000:1000
ENV NODE_ENV=production
ENTRYPOINT ["node", "dist/main.js"]

# NFR-SEC-003/010: retain the Caddy release and modules with a pinned Go toolchain.
FROM go-toolchain AS web-build
ENV GOTOOLCHAIN=local CGO_ENABLED=0 GOBIN=/out
ENV GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
WORKDIR /caddy-build
COPY deploy/caddy-build/go.mod deploy/caddy-build/go.sum ./
RUN go mod download
RUN go test crypto/tls -run '^(TestKeyUpdateSpamPostHandshakeTLS13|TestMultipleKeyUpdate)$' -count=1 -timeout=60s
RUN --network=none go build -mod=readonly -trimpath -tags nobadger,nomysql,nopgx \
    -ldflags '-X github.com/caddyserver/caddy/v2.CustomVersion=v2.11.9' \
    -o /out/caddy github.com/caddyserver/caddy/v2/cmd/caddy
COPY scripts/go-notices /notice-collector
COPY scripts/distribution/caddy-modules.json /notice-collector/caddy-modules.json
# AC-MNT-004: exact compiled sources and original notices, with no network access.
RUN --network=none cd /notice-collector && GO111MODULE=off go test -count=1 -v . && \
    go run main.go -inventory /notice-collector/caddy-modules.json
RUN mkdir -p /out/notices/go && \
    cp /usr/local/go/LICENSE /out/notices/go/LICENSE && \
    cp /go/pkg/mod/github.com/caddyserver/caddy/v2@v2.11.9/LICENSE /out/notices/LICENSE && \
    go version -m /out/caddy && test "$(/out/caddy version)" = v2.11.9

FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS web-files
# Apply the Alpine security updates published after the selected Caddy image.
ADD --checksum=sha256:7b05bc778b8b25cd880835b40114182bd4d1581717504d0129c810c0a14291cb https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/zlib-1.4-r0.apk /tmp/zlib-1.4-r0.apk
ADD --checksum=sha256:4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.10-r0.apk /tmp/libcrypto3-3.5.10-r0.apk
ADD --checksum=sha256:f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.10-r0.apk /tmp/libssl3-3.5.10-r0.apk
ADD --checksum=sha256:5aa726009dd00e4b0f07cc78b8ed7310c02dd628e2cc093cd8d2af577538b88b https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-1.37.0-r32.apk /tmp/busybox-1.37.0-r32.apk
ADD --checksum=sha256:d07c503fd58968b3246c37a03084f053e58aaa81e7317a89983e603e93c30b8b https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-binsh-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk
ADD --checksum=sha256:4e3079af6bfb7ff406283fca446100744543defdbae4baa61b1787028e4d7739 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/ssl_client-1.37.0-r32.apk /tmp/ssl_client-1.37.0-r32.apk
# NFR-SEC-010 / AC-MNT-004: Caddy and the BusyBox health probe do not use curl.
# Resolve orphan libraries offline, preserving the installed-package inventory.
RUN apk add --no-network /tmp/zlib-1.4-r0.apk /tmp/libcrypto3-3.5.10-r0.apk /tmp/libssl3-3.5.10-r0.apk \
      /tmp/busybox-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk /tmp/ssl_client-1.37.0-r32.apk && \
    apk del --no-network curl && \
    rm /tmp/zlib-1.4-r0.apk /tmp/libcrypto3-3.5.10-r0.apk /tmp/libssl3-3.5.10-r0.apk \
      /tmp/busybox-1.37.0-r32.apk /tmp/busybox-binsh-1.37.0-r32.apk /tmp/ssl_client-1.37.0-r32.apk /usr/bin/caddy
COPY --from=web-build /out/caddy /usr/bin/caddy
COPY --from=web-build /out/notices/ /usr/share/caddy/

# A fresh graph excludes the replaced binary and removed transfer-tool payloads.
FROM scratch AS web
COPY --from=web-files / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENV CADDY_VERSION=v2.11.9 XDG_CONFIG_HOME=/config XDG_DATA_HOME=/data
WORKDIR /srv
COPY --from=build /workspace/apps/web/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]

# Build/test tooling is separate from application images and is not a distributable.
FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS acceptance
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY --from=build /workspace/node_modules ./node_modules
COPY --from=build /workspace/apps ./apps
COPY --from=build /workspace/packages ./packages
COPY --from=build /workspace/package.json ./package.json
RUN node node_modules/@playwright/test/cli.js install --with-deps chromium && apt-get update && apt-get install -y --no-install-recommends libnss3-tools && rm -rf /var/lib/apt/lists/*
COPY scripts/acceptance ./scripts/acceptance
CMD ["node", "scripts/acceptance/run.mjs"]
