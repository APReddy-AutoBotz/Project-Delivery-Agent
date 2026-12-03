# Distribution evidence validation

Requirements: NFR-SEC-010, NFR-MNT-004, TR-TEST-001/002; AC-MNT-004;
OPEN_SOURCE_POLICY; STORY-004; Issue #5; ADR-014; EXEC-003.

## Exact Perl reference metadata refresh, 2026-11-14

PR #164 candidate `f5748d1` passed hosted verification (2,582 unit, 335 integration,
301 browser tests, migration bootstrap and exact 85-table recovery). Its immutable
production acceptance also passed, including both customer database profiles,
upgrade and restore. Foundation run `43614047762` nevertheless failed when
distribution collection rejected the changed related-advisory envelope. No
successful distribution artifact or merge is attributed to that run.

The observed indirect hash is
`44777af41dd30d5176a4d251560ffa971b8b26c5186c30c2dabd20d0d8a5ef7c`;
the previous pin is
`ccff737b906311180c94021c466c81a276d0235b4ce94e526d515cd6f40359f0`.
The direct profile changes from
`22159dfe26671c56ed61b52810f3a3179bd5b001bb984a642ca3b0a332471d6e` to
`ff62847f097d17a0db7a3a2576ca850c9050ebd640bc63a4df3c8d004ca8dea6`.
For each normalized profile, the sole changed leaf is
`relatedVulnerabilities[0].urls[2]`, appending
`https://cert-portal.siemens.com/productcert/html/ssa-457936.html`.

The retained [primary NVD API response](https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=CVE-2026-8376)
is 5,557 bytes, SHA256
`422097ed2cb04fae581ab06c56980bc6952d5b6308845a39658cd15015ebb3fa`,
last modified `2026-11-10T13:19:41.447`. Its ordered references corroborate the
addition. Siemens and [Debian](https://security-tracker.debian.org/tracker/CVE-2026-8376)
retain the 32-bit prerequisite. Debian still marks u3 vulnerable and u4 fixed;
this change neither patches Perl nor establishes whole-image safety.

Fresh Windows scans use Grype 0.118.0 from the checksum-pinned archive, a fresh
validated vulnerability database and the unchanged scanner configuration. API
and database scans on retained ordinary PR #49 SBOMs produce the exact two hashes
and five selected occurrences; unchanged pure report validation, selected
advisory/artifact checks and package/file/layer facts pass. Independent non-author
reviews corroborated those results. The separate fixture records input/output,
raw match and scope-facts hashes. These local historical-image scans corroborate
the profiles; they are distinct from the failed Linux runner's unavailable raw
inputs and from new candidate image evidence.

The amendment changes only 20 exact policy pins (16 indirect, four direct) across
eight existing target/scope inputs. The original fixture and previous fix-refresh
regressions remain. New controls verify the exact append and reversible old/new
hashes, every policy binding, and rejection of missing, old, changed, reordered,
duplicate or additional references and unknown related fields without regenerating
expected hashes. Matcher, normalizer, proof scope, raw findings and all five
release holds remain unchanged. Focused tests, immutable candidate review, fresh
full CI and complete trusted artifact replay remain required before merge.
Local focused validation passed 313 tests across the Perl, gosu, distribution and
Node supplemental suites, with architecture and documentation checks passing.
These checks do not replace the pending full hosted and artifact gates.

## Matched Perl package architecture, 2026-09-09

Schema 11 requires 87 files, including the new policy and static analysis. The
version-3 ledger composes separately verified sources and preserves the previous
92 gosu rows. The architecture rule may cover only the 20 independently validated
baseline observations. Twenty-eight module-absence candidates remain deferred;
the other 172 batch inputs retain their first-pass needs-review result.

The original Debian archives match primary package SHA-256 and size metadata.
Static ar/tar/ELF/configuration inspection, without target execution, verifies
11,352 present owned-file comparisons and 360 material/alias bindings across
eight scopes. All relevant ELF files are 64-bit x86-64, and matching configuration
establishes eight-byte pointers, IV/UV, size_t and long. Four-byte C int does not
mean a 32-bit Perl build. Missing owned entries are explicitly reviewed documents,
manuals and lintian records. Original source versions are not claimed patched.

Replay pins complete package metadata, physical coverage, aliases, supplying
layer ordinals, relationships, advisory semantics and the remaining native match
envelope. Original IDs and complete raw match hashes are retained in each new row.
Policy version 2 pins two exact related NVD descriptions with the same reviewed
32-bit precondition. Only validated daily EPSS date, score and percentile are
normalized in a comparison copy: exact keys and CVE identity, a real ISO calendar
date and finite probabilities in [0,1] are required. Unreviewed descriptions,
malformed enrichment, new fields and changed matching semantics fail. Raw scans
retain all values. Complete old/new scanner-metadata review is recorded separately
from unchanged package/file payload comparison, with exact occurrence/field
receipts; the existing 14 generated payload SHA exceptions do not change.
The refreshed local scan adds four observations on an existing web module, two
High and two Medium. Retain all four as needs-review and require their exact
fresh bindings separately from the 2,726 baseline matches. Added observations
are not normalized away or covered by the Perl/gosu dispositions.
Unknown source packages, changed bytes, missing or duplicate files/relationships,
added named/identical carriers or libperl consumers, and changed match evidence
must fail. Trusted checkout anchors reject a mutually forged archive policy and
analysis. The scope remains the matched package, not arbitrary whole-image absence.

The new regressions cover this contract in both scopes and every target, preserve
duplicate scanner observations separately, and exercise the actual anchors and
64 KiB/512 KiB read boundaries. Immutable candidate review, complete native checks,
fresh packaged CI and independent downloaded-evidence review are required before
accepting the implementation. All original matches and five release gates remain.
No runtime dependency, migration, authorization or connector scope changes.

PR #39's previously pending gates are complete: candidate and merged-main
foundation/documentation workflows passed, with independent exact-candidate and
fresh-evidence reviews. Its initial collector-limit failure remains historical;
only the corrected candidate's successful complete evidence was accepted.

## Gosu original notices

The database and operations image inventories identify the same installed
`gosu` bytes as the publisher's Linux amd64 1.19 asset. The original
license and patent texts cover gosu, Go 1.24.6, `github.com/moby/sys/user`
v0.1.0 and `golang.org/x/sys` v0.1.0. The Go module archives match the
checksums in the publisher's `go.sum`. The collector retains the full
originals and verifies the installed binary hash in both scanner scopes.
The bundle is available for the distribution notice review.
[Publisher asset](https://github.com/tianon/gosu/releases/tag/1.19) ·
[Publisher checksums](https://github.com/tianon/gosu/blob/1.19/go.sum)

### Bundled database gosu rebuild

Issue #5, NFR-SEC-010 and AC-MNT-004. The bundled database builds the
published gosu 1.20 source at commit
`29b939aa5bd4dc588af765b8248f6e39150d2565` with the existing pinned
Go 1.26.11 toolchain. Go resolves the exact commit through the public module
proxy and checksum database. This replaces the Go 1.24.6 standard library
embedded in the vendor binary while keeping the PostgreSQL entrypoint and its
user-switching behavior. The scratch copy excludes the replaced file from
the distributed layers. [Publisher release](https://github.com/tianon/gosu/releases/tag/1.20)

Both scan scopes bind the binary to the reviewed SHA-256 and size in
`scripts/distribution/gosu-rebuilt-components.json`. The original notices
have the same content hashes as the historical bundle. The collector
combines those bytes with the rebuilt component versions and sums.
Replay selects the inventory for the captured build and checks the native
files against it. The legacy advisory dispositions remain bound to the
reviewed 1.19 binary. Keep new scanner matches available for review.
Operations continues to exclude gosu. Revert the image and evidence changes
together and repeat packaged acceptance before using the previous image.

## Gosu advisory batch, 2026-09-09

Schema 10 keeps 85 files. Policy/analysis/ledger version 2 supports 23 independently
scoped rules, comprising the previous GO-2026-4337 rule and 22 additional advisory
IDs. The PR #38 baseline contains 88 newly covered observations plus four previous
dispositions; all 826 original High/Critical observations remain intact. The other
734 observations receive no new disposition. Four GO-2026-4970 instances remain
open: os is present and this batch does not establish a function-level exclusion.

Primary advisory evidence retains exact source hashes and all affected imports,
symbols and version ranges, including multiple-module advisories. The first-party
`scripts/distribution/analyze-gosu.go` reader queries complete emitted/inline names,
emitted functions and source files, including trimpath-relative paths. It retains
all prior full-list and ELF section hashes. Required packages have zero matches;
the os control has 36 functions, 51 names and 15 files. Independent replay and
per-occurrence native bindings are required before these results are accepted.

Run the utility against the exact 1,769,900-byte binary using the pinned
`golang:1.26.8-alpine3.23` digest from `deploy/Dockerfile`. Use an offline nonroot
container with read-only root/inputs, no capabilities, no-new-privileges, bounded
memory/CPU/PIDs and disposable executable build tmpfs. Set GOTOOLCHAIN=local,
GOPROXY=off, GOSUMDB=off and GOCACHE in tmpfs. Only the first-party reader executes;
gosu is data. A replacement harness or separate PostgreSQL service would test
different code. No target execution, reproducible build or upstream signature
verification is claimed.

Regression coverage includes every rule, all four scopes, separate duplicate
observations, cross-advisory confusion, incomplete affected-import coverage,
missing/ambiguous metadata, present emitted/inline/file evidence and a ledger
larger than the previous 64 KiB bound. Policy/analysis are bounded at 128 KiB;
ledger reads at 512 KiB. Prior image/package/file/layer/advisory/freshness and forged
archive rejection tests remain. Original scans and all five blockers are preserved.

The focused disposition/distribution gate passes 108 tests. Native lint/type
checking, 433 unit tests in 23 files, seven builds, 13 documentation regressions
and traceability pass. Independent static replay validates 88 exclusions and
defers four Root observations; the checker reconstructs all 92 baseline ledger
rows and preserves every original artifact. Independent candidate review, fresh
packaged CI and downloaded evidence comparison remain required for this increment.
Compare original native rows to accepted PR #38
without new payload exceptions, preserving all source and notice evidence.

The first fresh CI passed packaged acceptance and failed while copying the
66,208-byte policy through an obsolete 64 KiB collector read bound. Collection
and trusted replay now share the same fixed-name 128 KiB reader. Tests exercise
the real expanded policy and reject foreign anchor paths; independent review
reproduced both the old rejection and corrected copy/revalidation. The corrected
candidate passed the complete native gate and requires fresh review/CI/evidence.

PR #38 passed all merge gates at `24894ba`, including independent candidate and
fresh evidence reviews, 418 unit tests, ten integration tests, eight browser tests,
17 packaged groups/two profiles, recovery and all 85 retained files. Candidate and
merged-main CI passed. Its reviewed Multer 2.3.0 override passed audit and exact
package/lock/notice comparison; future multipart work still needs finite upload
limits, including fieldArrayIndexLimit. No upload route is currently present.

## Retained selected-source correspondence, 2026-09-08

The reviewed source policy pins seven exact original JavaScript files from the
existing Node source commit, with independent Git blob identities and size/SHA-256
matches to seven observed resources. Both cp originals remain separate. Source
preparation preserves all 78,421 bytes in one canonical base64 bundle bound to the
exact source/resource/Node policy bytes. These two new files make schema 8 require
82 files. No complete source body enters a customer image or gets executed.

Preparation uses fixed HTTPS URLs with no redirects, expected-byte bounds,
30-second whole-response and 120-second whole-preparation deadlines. Offline
preparation reads opened regular files with sizes checked before allocation.
Failure removes stale preparation output; publication occurs only after all
seven originals validate. Collection checks the source inputs before scanner
installation and archives those same buffers without fetching source material.

The 63 new regressions exercise exact pair completeness, both cp files,
source/commit/path/blob/hash substitutions, lossless UTF-8 and newline preservation,
canonical base64/JSON, decode/read bounds, network/status/body/deadline failures,
six physical target/scope bindings, policy whitespace, omitted residual records,
ncrypto/target claims and coordinated policy/bundle/receipt/summary forgeries.
The expanded five-suite focused run passes 284 tests. An independent precheck
verified 34 original-byte/bundle/fake-fetch/CLI controls; the scanner-install
ordering fix passed bounded recheck. Six retained-image diagnostic scope replays
pass. Native lint, type checking, all 372 unit tests across 22 files, seven builds,
thirteen documentation regressions and traceability pass. Fresh candidate CI,
downloaded verification and independent candidate approval remain merge gates.

Derived source-correspondence arrays preserve all 24 residual source identities
and existing path candidates. Six sections carry seven exact selected-file
observations; execution, full-component membership and licence applicability remain
unresolved. ncrypto is unchanged. Sources and archive hashes are never normalized;
independently trusted policy contents use the established syntax-whitespace
contract, while candidate archived policy bytes must equal committed Git blobs.
Existing original Node/supplement/npm/Go/browser and native scanner checks remain
mandatory. All five release blockers and complete-release denial remain active.

## Observed Node resource evidence, 2026-09-08

The current increment records 371 string resources and one own undefined `configs`
entry from the unchanged Node binary. All three isolated diagnostic probes agree
on 9,352,034 UTF-8 bytes. An independent probe using a separate descriptor traversal
matched every identifier, type, descriptor, size and digest. The initial all-string
assumption failed safely; the undefined observation is preserved explicitly.

The fixed probe enumerates all own keys, refuses symbols/accessors/unexpected
types, checks size bounds before allocation and never evaluates resource bodies.
Precheck found lone surrogates could collapse to replacement-character hashes;
lossless UTF-8 round-trip validation now rejects them before hashing. Retained
replay binds raw output and receipts to accepted images in both scopes and compares
archived policies with independently supplied trusted checkout content. Coherently
rewriting an archive's pins, outputs, receipts and summaries cannot authorize them.

The schema-7 manifest requires 80 files. All 24 residual original notice sections
are derived from the already validated source tuples. Seven resource identifiers
are path/name candidates for six sections; neither observation nor an unmatched
mapping proves source equivalence, execution, compiled membership or licensing.
ncrypto remains unresolved. Original notice files and dependency versions remain
unchanged. Required native checks, immutable candidate review, fresh packaged CI
and downloaded evidence comparison remain merge gates for this increment.

Native lint, type checking, all 309 unit tests (54 resource tests), seven builds,
thirteen documentation regressions and traceability pass. The fixed probe passes
all three diagnostic images and six scope replays without changing inventory
pins. Separate precheck confirmed the encoding correction and policy trust
boundaries. PR #36 merged `d107997` as `889716b` after separate exact-candidate
approval, passing required CI and all 80 downloaded file/replay checks. Ten
integration/eight browser tests, 17 packaged groups and both customer profiles
also passed. All ten native scope comparisons retained complete file/package/
licence records; dynamic image/layer identities and generated SHA256 changes
remained explicit. Full source/resource equality was researched separately and
becomes retained implementation evidence only through the successor above.

PR #35 merged `174bd8d` as `43b59f8` after separate review, all candidate checks and
73-file downloaded verification passed. It verified 255 unit, ten integration,
eight browser and 17 packaged test groups with both customer profiles. Its initial
database artifact upload failed with an intermediary HTTP403 after tests passed;
the scoped failed-job retry succeeded. All ten accepted image/scope comparisons
passed, accounting for notice additions and explicit generated-file hash changes.
Its merged-main CI also passed. Complete distribution approval remains open.

## PowerPoint dependency notices

The API and worker images carry the same `isarray@1.0.0` manifest and
README as the lockfile-matched package archive. The README contains the
complete MIT notice. The collector captures
that exact file and checks its digest and supplying layer in the runtime
and all-layer scans. [npm archive](https://registry.npmjs.org/isarray/-/isarray-1.0.0.tgz)

The `https@1.0.0` archive contains only a manifest. PptxGenJS 4.0.1 uses
the Node `node:https` module. The workspace override removes the
metadata-only dependency from PptxGenJS's installed tree. The dependency
check requires that exact parent version and child edge in the review register.
Distribution
approval still requires the existing review. [npm archive](https://registry.npmjs.org/https/-/https-1.0.0.tgz)

## Node supplemental original notices, 2026-09-08

The current increment packages original source attribution for two existing Node
libraries. The policy pins four unchanged originals from the reviewed Node commit,
nbytes's complete 1,064-byte LICENSE and 149 SQLite comment occurrences totalling
144,879 bytes. Independent source preparation verified full sizes, SHA-256 and
Git blob identities. A separate stateful C lexer confirmed every pinned extract
is an actual block comment, preserving duplicate and conditional/header material.

The build fetches only those four fixed HTTPS URLs with timeout/byte bounds and
no redirects. Offline packaging rechecks full source, executable and root-notice
hashes, and discovers comment coverage before writing outputs. Opened-file size
checks precede bounded allocation. The final images contain 150 original notice
files and an index; source code and helpers stay in build stages. Captured notice
bytes, namespace, image and independent supplying-layer identities must match in
both scopes, and the schema-6 retained checker repeats the same reconciliation.
The supplemental policy makes 73 required evidence files.

Precheck found two implementation gaps: changed source roots could hide required
occurrences, and local source reads checked size after allocation. Fixed roots
and per-component counts now reject empty coverage claims; bounded descriptor
reads check size first. Regression cases cover coherent policy/index/file
omission, wrong source/range/namespace, substituted bytes or binary, missing and
extra copies, links, foreign layers, forged retained summaries, fetch failure and
original C comment discovery. All 68 supplemental tests pass, including rejection
of full SQLite source and build-helper paths in distributed images. Native lint,
type checking, all 255 unit tests, seven builds, thirteen documentation regressions
and traceability checks pass. The three diagnostic images build successfully;
final real-image replays, fresh immutable CI and separate candidate review remain
required before merge.

PR #34 merged `b0a9bd2` as `5071962` after separate review, required candidate CI
and all 72 downloaded hashes/replays passed; its merged-main CI also passed.
It verified 187 unit, ten integration, eight browser and 17 packaged groups with
both customer profiles. Across its rebuilds all native file metadata and other
SHA256-inventoried contents matched; generated pnpm state/APK log differences
were preserved explicitly without claiming complete filesystem equivalence.

Supplemental coverage is not complete licence approval, binary composition or a
signed build attestation. ncrypto's component attribution, all three literal root
notice gaps and remaining source/header/platform/data applicability stay explicit.
Unresolved vulnerabilities and other release gates are neither waived nor
reclassified by source-notice collection.

## Node binary metadata and source coverage, 2026-09-08

The current increment extends NFR-SEC-010 / AC-MNT-004 with exact executable and
source-notice coverage in the three existing Node targets. A reviewed policy pins
the binary, eleven original source files, complete metadata snapshot and original
notice partition: root preamble plus 44 sections. Every section must match its
actual heading, source path, byte boundaries and digest. No original notice is
rewritten or new runtime package installed.

The bounded direct Node probe executes only after binary/notice image binding
passes. It disables pulling/networking, overrides the application entrypoint,
uses nonroot read-only execution with no mounts, drops capabilities and limits
time/resources/output. Exact raw stdout and the complete target/image/run/argv
receipt are retained. Failed commands trigger cleanup of their unique probe
container. Both scopes validate every observed binary copy and original notice;
the operations image's distinct valid supplying layers are preserved.

Schema 5 adds `node-components.json`, three raw `.node-metadata.json` files and
three `.node-receipt.json` files to the prior 65-file manifest. Downloaded checks
replay Node metadata/receipt/source coverage, compare both derived review objects
and repeat all runtime-tooling exclusions, alongside existing npm and Go checks.
The native scanner records remain unchanged. Metadata/library identities are
scoped to the exact Node binary, not inferred application npm packages.

Focused tests cover wrong/surplus/missing executables, wrong image/config/layers,
notice substitution, omitted source-only sections after span rehashing, malformed
or mistyped metadata, extra/missing keys, disabled QUIC, full V8/zlib identities,
weakened or cross-target receipts, bounded-command failure cleanup and forged
retained summaries even when file hashes agree. A real diagnostic probe passed
on all three existing local images with six native scope replays. It preserved
29 metadata keys and 44 sections; three unrepresented library attributions remain
explicit. A separate precheck found unrelated source-section mappings and missing
disabled-component mappings were accepted. Both now fail, with four regression
cases. Local lint, type checking, all 187 unit tests (52 Node cases), seven builds,
thirteen documentation regressions and traceability validation passed. Fresh
immutable candidate CI and non-author review still gate merge.

The source notice is a superset: 24 sections have no dedicated version key and
retain unresolved shipped membership. nbytes/ncrypto/sqlite root-notice gaps,
ICU-related data, unversioned sources and nested/header/platform applicability
remain review work. Metadata receipts are integrity evidence, not signed runtime
attestations or proof of complete binary source composition. Distribution approval
remains false, and this increment assigns no vulnerability or legal disposition.

PR #33 merged reviewed `ff1c301` as `6ff5c63` after independent review, all required
candidate CI and 65-file retained evidence verification. It passed 135 unit, ten
database/API, eight browser and 17 packaged groups with both customer profiles.
Generated pnpm state/APK log hashes differed between builds; their contents were
not captured, so complete filesystem reproducibility was not established. All
other inventoried file contents, package versions and original license/source
contents matched. The public PR links its review and required CI results.

## Npm source notices and physical attribution, 2026-09-08

The preceding increment fixes twelve identified capture/attribution gaps in existing
image contents. Seven occurrences have complete original MIT notices in the
README files of @tokenizer/token 0.3.0, pg-types 2.2.0 and pgpass 1.0.5. Five API
RxJS entrypoint manifests already reconcile to locked rxjs 7.8.2, whose original
LICENSE.txt is captured. The new policy pins the four source coordinates, archive
integrity/provenance, root and embedded manifest hashes, exact targets and original
notice hashes/sizes. No generic license text or changed package files are added.

The checker requires captured original notice contents, regular-file metadata,
matching SHA-256/size and the correct physical package/layer. Manifest metadata
hashes are matched to the reviewed publisher archive originals. Each occurrence
retains target, image ID, scope, scanner package ID, original manifest and notice
file/layer identities. It reports named-file capture separately from source-pinned
README and parent attribution. Native UNKNOWN entrypoint versions and scanner
license observations remain unchanged; a zero missing-notice count is not legal
approval.

Both scopes perform application lock reconciliation and notice attribution.
Ordinary notice ownership follows the nearest physical manifest and cannot cross
node_modules boundaries. Reviewed embedded manifests may use only their unique
same-layer locked parent; child-specific notices are preserved too. Repeated
coordinates or identical texts do not collapse distinct image/layer occurrences.
Missing selected root/entrypoint manifests or notices fail even if report entries
are also omitted. Unknown inheritance remains uncollected rather than waived.

Schema 4 adds `npm-notices.json` to the 65-file manifest and retains the Go notice
contract. Downloaded validation replays the new calculation from native reports,
checks archived lockfile bytes against their derived inventory, and compares
original notice bundles and recorded review objects in both scopes. Tests cover
source/content/metadata changes, missing captures, wrong parents/versions/layers,
child-specific notices, nested unrelated packages, repeated occurrences,
noncanonical/duplicate/link paths and rewritten retained summaries.

All 75 focused distribution tests passed, including 17 npm cases. One initial
negative fixture reached the earlier retained-review consistency check; the
fixture now keeps that record consistent and proves the intended scope-attribution
denial. No production assertion was weakened. An older local image was rejected
by the existing application-inventory guard because its own workspace manifest
had no version; current diagnostic images were rebuilt for actual scanner checks.
All six current API/worker/operations scope scans passed, preserving original bytes
and resolving the eight/two/two direct-capture or parent-attribution gaps. These
are local diagnostics; BuildKit did not retain clean Git provenance, and full
immutable candidate acceptance remains required.

Local lint, typecheck, all 135 unit tests in 18 files, all seven workspace builds,
13 documentation regressions and documentation traceability passed. The source
register still contains 245 requirements, 91 criteria, 38 stories and 135 planned
test specifications. Required candidate CI, downloaded evidence verification and
an independent non-author review remain final merge gates. No image is pushed or
release approved.

Prior PR #32 completed independent review, all required CI and 64-file immutable
evidence verification before merge; its merged-main CI also passed. Its original
Go notice inventory and compiled binary remain unchanged in this increment.

## Implemented contract

After successful production and customer-composition acceptance, CI runs
`node scripts/collect-distribution.mjs`. It requires the same clean source SHA
and tree, both customer profiles and their exact accepted application/database
image identities. It scans five targets serially: API, worker, web, operations
and PostgreSQL/pgvector. Test-only acceptance and identity images are excluded
from the proposed customer distribution.

Each target gets separate runtime (`squashed`) and `all-layers` native Syft and
SPDX 2.3 SBOMs, full Grype reports, observed original notice bytes, image filesystem
identity and review inventories. Historical files retain their file and layer
IDs; findings retain the supplying package locations. Application/npm-notice and
Go reconciliation use both scopes; static-browser reconciliation uses the runtime view. The
validator checks the ordered image filesystem layers, hashed image configuration,
scanner versions and reported scope, SPDX package correspondence, scan source, vulnerability database
identity/freshness and absence of suppression. The full original lockfile and its
registry integrity inventory are retained. Build-observed runtime packages must
match scanner packages and exact lock entries; versionless embedded module
manifests retain their parent relationship and review-required state.

The Vite build records included npm modules, original nested notice files and
final asset hashes after CSS finalization. It includes Tailwind's generated-style
provenance explicitly. The web image contains the inventory and readable original
notices. Evidence validation compares every recorded asset with scanner file
hashes and rejects omitted JavaScript/CSS. A separate first-party browser SBOM is
scanned and converted to SPDX; it is not represented as scanner-discovered code.
Grype's file-source report does not echo file digests, so an invocation receipt
records its exact input/output hashes and the image-bound browser inventory hash.

`artifacts/distribution-evidence.json` schema version 3 is published only after every target passes
evidence validation. The same run directory contains all source reports and a
SHA-256 file manifest. `node scripts/check-distribution.mjs --evidence-only`
requires both scopes and rejects missing, changed, unexpected or unsafe file references. It
also revalidates both Go notice reports against their retained native SBOMs and
the exact `caddy-modules.json` inventory. Schema-2 evidence cannot satisfy this
expanded contract. The default check
refuses release: collection is not a completed license review, vulnerability
disposition or trusted signature. There is no option to approve distribution by
setting a boolean, emptying a blocker list or overriding scanner configuration.

## Validation state

Local diagnostic probes use an existing image and built browser assets; they
are not candidate acceptance. The pinned tools identified 385 packages and
captured 388 original notice files in the API probe, with 242 unreviewed scanner
matches. Eight browser components were scanned with zero matches in that probe.
These observations are version/database-specific and are not vulnerability
dispositions or release claims. Local lint/typecheck, all seven workspace builds,
architecture/OpenAPI/direct-dependency gates and 13 documentation regressions pass.
The new negative tests cover image/package substitution, stale or filtered scans,
missing notices, browser asset changes and lockfile reconciliation. Exact-candidate
remote artifacts are recorded after the required checks complete.

PR #24 merged reviewed `a720ec57f144864c4bd9fcae433ebfefdccf974b` as
`438cc13bd5d04d6253ad96c699fe0be09f3ea295` after independent approval and all
[matching checks](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/34051843789).
Its downloaded schema-1 bundle has 37 verified files, five accepted image identities
and eight browser components. Exact source/tree, test results and observed counts
are in the [immutable acceptance record](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/24#issuecomment-5561360890).
Merged-main CI 34052815887/34052815843 also passed. This is historical evidence;
the schema-2 runtime/layer increment requires new accepted images and matching CI.

## Runtime packaging gate

API/worker preparation removes global npm/Corepack/Yarn payloads and commands.
The final runtime copies that cleaned filesystem into a fresh layer graph while
preserving its explicit execution configuration. Operations now retains Node's
original bundled notice. `scripts/distribution/runtime-policy.json` binds the
pinned Node version to its publisher notice hash. Both scanner scopes reject a
missing/changed notice, unexpected Node version, package-manager package record,
global payload or command link, including material hidden by a later deletion.

Regression tests exercise scope substitution, missing file/package layer identity,
overwritten notices at the same path, retained commands/payloads, relocated tool
packages and notice/version drift. The local runtime-only probe is diagnostic;
the full production harness must still pass on the candidate images. No reported
match is waived, and remaining OS/ingress findings are not declared resolved.

The local runtime-only build passes restricted UID/GID 1000 execution and original
notice hash checks; both scopes report 93 packages, 101 notice files and 224
unresolved scanner matches. A real intermediate-stage negative control has no
package managers in its runtime view but retains them in lower layers: the runtime
check passes and the all-layer check rejects it. The fresh final runtime passes
both checks. These are diagnostic builds, not full candidate acceptance.
One existing local health test exceeded its 20-second timeout while scanner
processes were active. After scanning finished, the unchanged full unit suite
passed all 72 tests; no timeout or assertion was weakened. Matching remote
application and packaged checks remain required for the candidate.

## Remaining release gates

### Compiled Go notice increment

Requirements NFR-SEC-010 / AC-MNT-004; Issue #5, ADR-014 and EXEC-003. The pinned
inventory contains Caddy plus 143 compiled dependencies, with exact versions/h1
values and 197 original notice paths/hashes (994,442 bytes). The Go build helper
checks binary bytes/build metadata, independently rehashes exact cached ZIPs and
copies original attribution under network isolation. No source/cache/helper
executable is shipped. The index records ZIP SHA-256 separately from content h1;
neither cache metadata nor ZIP encoding is treated as a substitute for content
verification. All modules currently have matching attribution files.

The collector's Go tests cover original CRLF bytes, reordered/recompressed ZIPs,
source/notice/h1 tampering, nested-notice omission, unsafe/duplicate/link paths,
unsupported encoding/size, module replacement and compiler/settings drift.
JavaScript tests cover both scopes, module identities, altered original bytes,
omitted manifest/file pairs, mismatched binary/index/layers, extra lower-layer
copies, source leaks, inventory drift and rechecking retained reports. Identical
texts retain separate module identities. JSON/source files such as the verified
mergo `testdata/license.json` are excluded by the documented matcher.

The first local offline metadata lookup failed because `go mod download` attempted
a module lookup with `GOPROXY=off`. Direct exact-cache ZIP reads succeeded under
the same Docker network isolation while retaining independent compiled/pinned h1
checks. All five Go test groups passed, and the build collected the expected 144
modules and 197 files. The 58 JavaScript distribution tests passed. A diagnostic
image built before inventory formatting was correctly rejected for a stale
inventory-byte hash. After rebuilding with the formatted inventory, both native
image scopes passed: 144 modules and 197 original notices, unchanged package
versions/Caddy/BusyBox/trust-store/root-notice hashes, and rejection of the prior
root-notices-only image. The diagnostic runs used UID 1000, a read-only filesystem,
no network, dropped capabilities and no new privileges. They do not replace
complete immutable candidate CI acceptance.

Local lint, typecheck, all 118 unit tests in 17 files, seven workspace builds and
13 documentation regressions passed; the focused distribution suites passed 58
tests. Documentation validation covers 245 requirements, 91 criteria, 38 stories
and 135 test specifications. Default CI execution, packaged customer profiles,
all source-bound evidence files and a fresh non-author review remain final gates.

Schema 3 retains the exact module inventory in its file manifest and requires
image-bound Go notice reconciliation separately from npm `missingPackageNotices`.
Native scanner license observations remain unchanged and legal review stays
mandatory. This source-module superset does not establish which nested asset,
platform, header or generated-data terms apply. Complete repository, packaged
customer and downloaded artifact gates are required before merge; this increment
does not complete AC-MNT-004, vulnerability dispositions or trusted signing.

### Web transfer-tool increment

Requirements NFR-SEC-010 and AC-MNT-004, with NFR-SEC-003 compatibility retained;
Issue #5, ADR-014 and EXEC-003. Remove unused curl and the exact nine-package
closure recorded in FOUNDATION_IMAGE_REGISTER.md before copying the prepared
filesystem into the final web image. Preserve all retained versions, Caddy binary,
publisher tags/notices, BusyBox/wget and the trust store. The pure-Go compiler
contract is required so native-library assumptions remain explicit.

The focused distribution suite passes 47 tests. New negative controls cover
removed package/source records, relocated commands and libraries without package
records, missing policy and changed CGO settings. Positive controls retain the
health probe, trust store and shared OpenSSL libraries. Required final validation
includes the full repository suite, both image inventory scopes and both customer
profiles against this candidate's immutable images. Reject unexpected package
removals or upgrades and compare retained binary/notice hashes with PR #30.

Local lint, typecheck, all 107 unit tests, seven workspace builds, 13
documentation regressions and documentation validation passed. One initial
parallel run produced no startup-control output at its child-process time limit;
the unchanged isolated control and complete suite passed with two workers.
The final focused tests also passed after separating package-name and
package-origin controls. Default CI execution remains required before merge.

PR #31 subsequently merged reviewed `92f184d` as `d546e14` after all required
candidate checks, independent review and downloaded evidence verification passed.
Its final candidate run passed 107 unit, ten database/API, eight browser and
17 packaged groups; all 63 artifact hashes and both customer profiles verified.
Merged-main CI passed. The public PR record links the CI and review evidence.

Package removal is not an exploitability verdict. Keep complete scanner output
and all unresolved release gates; no suppression or legal waiver is introduced.
No database migration, connector scope or authorization change. Roll back through
a reviewed packaging revert, with no database recovery needed.

### Web runtime toolchain increment

PR #30 merged as `62bcbe6` after exact non-author review of `c7bbfb6`, successful
[foundation CI](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/34148350613)
and matching documentation CI. All 63 artifact hashes, five image identities,
eight browser components, both customer profiles and 17 packaged groups verified.
CI passed 103 unit, ten database/API and eight browser tests, seven builds and
13 documentation regressions. Subsequent
[merged-main CI](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/34149934868)
also passed. These results do not close the remaining distribution gates.

Requirements NFR-SEC-003/010 and AC-MNT-004, tracked in Issue #5 and EXEC-003.
The web build retains Caddy 2.11.4 and its upstream module versions, uses the
pinned Go 1.26.8 toolchain and preserves original Caddy/Go notices. A fresh final
layer graph excludes the replaced binary. Both scanner scopes now require every
observed Caddy/Go copy to match the compiler/release policy and every protected
notice to match its original hash; missing evidence is rejected.

Local lint, typecheck, all 103 unit tests, all seven workspace builds, 13
documentation regressions and documentation validation passed. The first direct
module build reported an unknown Caddy display version; the build now supplies
the upstream-supported version linker field and asserts its output. Actual
module/compiler identity remains independently checked from binary metadata.

A binary dependency comparison also caught the publisher's omitted storage
backends. The build retains its `nobadger,nomysql,nopgx` tags; runtime evidence
rejects absent or changed tags. The final image must retain the original
dependency versions and contain no additional backend modules.

The build executes upstream TLS record-limit and adjacent protocol regressions
with a bounded timeout. These are toolchain tests, not a load test of a deployed
service. The focused distribution suite passed 43 tests, including old extra
runtime copies, missing compiler/module evidence, incorrect entrypoint and
missing/substituted notices. Full candidate repository, browser and both-profile
packaged checks remain required before merge. Their immutable image evidence
must match this candidate; earlier-image evidence cannot satisfy this change.

Detailed finding assessment is private. Remaining scanner observations and
release review gates are not waived. No database, authorization or connector
scope change is included. Restore the previous development image to roll back;
customer release requires independent acceptance of the selected image.

STORY-004 / CI-MNT-004 are still in progress/planned. R0 remains 3/5 and R1 0/33.
Complete adoption/registry integrity review, OS and transitive license decisions,
missing original notices, complete Node bundled component reconciliation, compiled
pgvector and Caddy dependencies, review of distributed lower layers, vulnerability triage/remediation and
trusted release signing remain required. The existing acceptance runner continues
to emit `distributionAccepted: false`; collection never pushes an image or
activates customer services. Raw scanner matches are not validated exploit paths.

## Impact and recovery

Private application manifests identify the existing foundation version 0.1.0;
browser builds add static inventory/notice assets. CI adds development-only pinned
tools and report artifacts. API/worker package-manager removal changes their
filesystem and image graph; operations adds the existing binary's original notice.
Business behavior, application dependency and Node/base-image versions,
permission policy, schema, migration history and connector scopes are unchanged.
Revert this tooling/build/workflow increment through review to roll back; no
database rollback is required. The recovered local database/preview is preserved.
