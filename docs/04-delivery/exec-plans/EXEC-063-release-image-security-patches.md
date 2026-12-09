# EXEC-063: Patch the packaged database and web images

Status: Merged and verified
Requirement IDs: NFR-SEC-010, AC-MNT-004 and TR-DEP-001.
GitHub issue: [#5](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/issues/5).
Target release: R0 and R1
Last updated: 2026-11-27

The Product Owner included patch updates for the packaged PostgreSQL/pgvector,
Caddy and Go images. The distribution evidence from the reviewed delivery
candidate shows outdated Perl and OpenSSL in the database and operations
images, and outdated Alpine libraries and Go modules in the web image.
[Baseline image evidence](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/45988833473/artifacts/15194631068)

Keep PostgreSQL on major version 17 and retain the database and web deployment
contracts. Verify published image digests and installed package versions.
Refresh the exact Caddy binary, module inventory and notice anchors using the
existing collector. Recheck the applicability of existing dispositions against
the rebuilt files and preserve unresolved findings in the scanner evidence.

The PostgreSQL 17.12 and pgvector 0.8.7 image contains Debian Perl
`5.36.0-7+deb12u4` and OpenSSL `3.0.22-1~deb12u2`. Install Alpine's signed
zlib `1.4-r0` and OpenSSL `3.5.9-r1` libraries in the Caddy 2.11.9 image
using pinned SHA-256 digests. Compile Caddy with Go 1.26.11 and its published
module graph. That graph uses `golang.org/x/net` v0.60.0. The separate finding
that requires v0.62.0 remains open in the disposition review.
[PostgreSQL 17.12 compatibility notes](https://www.postgresql.org/docs/release/17.12/) ·
[Debian Perl fix](https://security-tracker.debian.org/tracker/CVE-2026-12087) ·
[Debian OpenSSL fix](https://security-tracker.debian.org/tracker/CVE-2026-75803) ·
[Alpine security database](https://secdb.alpinelinux.org/v3.24/) ·
[Go patch release history](https://go.dev/doc/devel/release)

The local Linux amd64 cross-build produced Caddy binary SHA-256
`00f78eb97113b27aa920e5cafbfe00ebd33d99b101fcf471d53c3447b6a702cc`.
The repository collector verified 147 compiled modules, their ZIP identities
and 201 original attribution files. The hosted build checks the same binary
and notice inventory in the packaged image.

Run the existing packaged customer profile and distribution checks. Compare
the targeted old and new package copies in the rebuilt scans. A source or pin
change takes effect after the reviewed images pass the required hosted checks.
The release review still covers inventory, licensing, findings, distributed
layers and signing. Keep the prior reviewed pins available for recovery and
record any exposures they would restore.

### Merged verification

PR #241 merged as `b1e0a0d50f3beb9a9f3d1002e074bcdf181f3ffd`. The actual main
run passed the packaged customer profiles and collected the SBOM and scanner
evidence for tree `12f5382cf45d429111c096679f7073c35161f861`. The reviewed bundle
has SHA-256 `2b1af25c449e6c8b5919e7ea35aa8ba5e43ffd9ea563617e74b9400b472979e7`.
[Main Foundation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/46004447287) ·
[Main Documentation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/46004447304) ·
[Distribution evidence](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/46004447287/artifacts/15202279938)

In the updated components, the scan comparison removed 10 distinct Critical
and 31 distinct High findings. Nine High findings remain in those components.
Customer release review still requires inventory, licenses and notices,
vulnerability dispositions, distributed layer review and trusted signing.

### Bookworm PAM and zlib follow-up

Pin Debian's signed Bookworm security packages for Linux amd64 and install
them offline in the repository-built API, worker, and operations images.
Debian publishes PAM `1.5.2-6+deb12u3` and zlib
`1:1.2.13.dfsg-1+deb12u1` as the fixed versions. Copy the patched operations
filesystem into a fresh layer graph, as for API and worker, to exclude the
superseded package bytes. Preserve the PostgreSQL client configuration and
operations entrypoint.
[Debian PAM advisory](https://security-tracker.debian.org/tracker/CVE-2025-6020) ·
[Debian zlib advisory](https://security-tracker.debian.org/tracker/CVE-2026-85091)

Verify the installed versions, packaged operations behavior, and both scanned
layer scopes. At this checkpoint the bundled database still used the vendor's
published image and carried both findings. Revert this change to recover the
previous image definitions and record the package exposures that would return.

The operations image runs its Node entrypoint as UID 1000 and invokes
PostgreSQL clients directly. Remove the inherited `gosu` executable before
copying the operations filesystem. The two image scans must both confirm
its absence. The bundled database still needs `gosu` to start PostgreSQL
under its service account. Continue to verify the database copy against the
archived original notices and preserve verification of earlier operations
archives that shipped the binary.

### Bundled database follow-up

The three PostgreSQL 17 Bookworm tags still resolve to the registered vendor
manifest. Apply the same five pinned Debian packages to the database base and
copy the patched filesystem into the bundled image. Preserve the original
PostgreSQL 17.12 startup metadata, pgvector version, data directory and `gosu`
startup dependency. The operations image continues to remove `gosu`.

The bundled customer overlay selects the reviewed image via
`PDAA_DATABASE_IMAGE`. Existing isolated acceptance and XLSX rehearsal use
the same resulting image in both fixture profiles. Check exact installed
versions, startup, TLS, backup and restore, original notices and both image
scan scopes. Recovery restores the prior image configuration and retains the
existing database volume. The external customer profile continues to use its
separately configured PostgreSQL host.

### Alpine OpenSSL and BusyBox follow-up

The merged web image in the December 2 scan contains OpenSSL 3.5.9-r1
and BusyBox 1.37.0-r31 in both scan scopes. Use Alpine's signed OpenSSL
3.5.10-r0 and BusyBox 1.37.0-r32 packages for the five installed copies.
The OpenSSL update includes the fixes in 3.5.9-r2. The BusyBox packages
keep the shell and SSL helper on the same version as BusyBox.
[Baseline image evidence](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/46911683861/artifacts/15626395125) ·
[Alpine security database](https://secdb.alpinelinux.org/v3.24/main.json)

Build with the existing checksum pins and offline package installation.
Verify the installed versions, shell and health probe, customer TLS
behavior and both post-build scan scopes. The existing scratch stage
copies the patched filesystem into the shipped web image. Reverting to
the prior reviewed web image restores the older OpenSSL and BusyBox copies.

### Bookworm util-linux follow-up

The December 9 distribution evidence records `util-linux` source packages at
`2.38.1-5+deb12u3` in the API, worker, operations and bundled database images.
Two Debian advisories account for 68 high-severity matches across the runtime
scans of those images. Debian's signed Bookworm security index supplies the
fixed version `2.38.1-5+deb12u4`.
[Baseline distribution evidence](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48243578021/artifacts/16256948631) ·
[CVE-2026-53613](https://security-tracker.debian.org/tracker/CVE-2026-53613) ·
[CVE-2026-53615](https://security-tracker.debian.org/tracker/CVE-2026-53615)

Install the eight already present packages from checksum-pinned Debian
downloads in the Node-based API, worker and optional XLSX decoder. Patch
`libfdisk1` in the PostgreSQL base alongside those eight packages for the
operations and bundled database images. Verify the signed package hashes,
installed versions, database and decoder acceptance, and both distribution
scan scopes on the rebuilt core images. Rollback selects the prior reviewed
image references and preserves the database volume. See Issue #5 and
requirements NFR-SEC-010, AC-MNT-004 and TR-DEP-001.

### Bookworm glibc follow-up

The December 9 distribution evidence matches CVE-2026-136270 to Bookworm
glibc `2.36-9+deb12u14` in the API, worker, operations and bundled database.
Both the runtime and distributed layer scans report the finding. Debian
advisory DLA-4975-1 identifies `2.36-9+deb12u15` as the fixed version.
[Baseline distribution evidence](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/48304733098/artifacts/16290958019) ·
[Debian advisory](https://security-tracker.debian.org/tracker/DLA-4975-1)

Install the signed-index pins for `libc6` and `libc-bin` through the existing
offline package installation in the shared runtime and the isolated XLSX
decoder. Update the installed `libc-l10n` and `locales` copies in the
PostgreSQL base alongside them for the operations and bundled database
images. Verify the package versions and CVE match in both scan scopes on the
rebuilt images. Run the existing packaged customer profiles and XLSX proof
to exercise database startup, backup and restore, and the decoder.

Rollback selects the prior reviewed image references and preserves the
database volume. Track the outstanding glibc and database libxml2 findings
in Issue #5. See NFR-SEC-010, AC-MNT-004 and TR-DEP-001.
