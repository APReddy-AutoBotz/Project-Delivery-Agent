# Open-Source Adoption Register

**Review date:** 2026-09-05

Every runtime dependency must be pinned through the lockfile and reviewed before release.

### Offline XLSX archive inspection

For FR-CON-006/007, the offline archive reader uses the exact published
yauzl 3.4.0 package (MIT) and its locked pend 1.2.0 dependency (MIT).
Yauzl provides lazy directory and local header inspection. The first-party
reader enforces the accepted ZIP subset, integrity and expansion bounds.
Public reviewed GitHub advisory queries returned no entries for these exact
versions at review time. The synchronous inflater is built into Node 24.
This is a development-only dependency behind one archive module. Replace it
behind that module if its maintenance or API changes. XML parser selection,
packaging and commercial distribution require their own review.
See the [pinned yauzl API](https://github.com/thejoshwolfe/yauzl/blob/3.4.0/README.md)
and [ECMA-376 package specification](https://ecma-international.org/publications-and-standards/standards/ecma-376/).

The offline worksheet decoder pins saxes 6.0.0 (ISC) with xmlchars 2.2.0 (MIT).
Saxes checks strict XML and expanded namespace identities without a native
library or a resource loader. Its upstream repository is archived. The
maintenance risk is accepted for the synthetic, development-only adapter.
A live worker requires a fresh parser, dependency and isolation review.
The independent comparison identified lossy expanded attribute handling in
saxen 12.0.0. Maintained libxml2 SAX2 is a possible isolated worker option
subject to native dependency and packaging review.
See the [pinned saxes parser source](https://raw.githubusercontent.com/lddubeau/saxes/v6.0.0/src/saxes.ts).
The installed npm package omits the full license text. The
[release-tag license](https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE)
contains both ISC notices. Record original license bytes and applicability
before any package distribution.

### Baseline components

| Component              | Purpose                   | Licence            | Decision             | Integration method                                        | Notes                                                 |
| ---------------------- | ------------------------- | ------------------ | -------------------- | --------------------------------------------------------- | ----------------------------------------------------- |
| React                  | Web UI                    | MIT                | Proposed             | Use published package                                     | Web framework; replacement would be costly            |
| Vite                   | Web build                 | MIT                | Proposed             | Use published package                                     | Standard static web build                             |
| Tailwind CSS           | Styling                   | MIT                | Proposed             | Use published package                                     | Avoid commercial Tailwind Plus assets unless licensed |
| shadcn/ui              | Component source patterns | MIT                | Proposed             | Copy only generated components with notices as applicable | Review component provenance                           |
| NestJS                 | API framework             | MIT                | Proposed             | Use published package                                     | Keep domain independent                               |
| PostgreSQL             | Database                  | PostgreSQL Licence | Approved             | Customer or bundled service                               | Core operational dependency                           |
| pgvector               | Vector extension          | PostgreSQL-style   | Proposed             | Database extension                                        | Optional semantic retrieval                           |
| Prisma                 | ORM/migrations            | Apache-2.0         | Proposed             | Use published package                                     | Wrap behind repositories                              |
| Graphile Worker        | Background jobs           | MIT                | Approved in baseline | Use published package                                     | Replacement: custom queue or Temporal                 |
| Vercel AI SDK          | AI provider abstraction   | Apache-2.0         | Approved in baseline | Use published package                                     | Wrap behind first-party interface                     |
| jira.js                | Jira SDK                  | MIT                | Approved in baseline | Use published package                                     | Wrap behind connector                                 |
| Microsoft Graph JS SDK | Microsoft 365 SDK         | MIT                | R2 proposed          | Use published package                                     | Wrap behind connector                                 |
| PptxGenJS              | PowerPoint generation     | MIT                | Approved in baseline | Use published package                                     | Template logic remains proprietary                    |
| ExcelJS                | Spreadsheet generation    | MIT                | Proposed             | Use published package                                     | Spreadsheet import may use separate parser            |

### Atlas PowerPoint renderer, 2026-11-25

The API and scheduled report worker share the baseline-approved PptxGenJS 4.0.1
renderer for management drafts. The renderer receives bounded plain text.
The [exact package record](DEPENDENCIES.json) contains publisher metadata.
Existing API and worker image inventory and distribution review apply.

PptxGenJS declares an image-size range of `^1.2.1`. Pin the
maintainer's 2.1.0 release through a reviewed transitive override for
[GHSA-5p2g-fcmc-qvqq](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq) and
[GHSA-w3rx-r6r6-pgpr](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr).
The text-only Atlas renderer is tested with the updated resolution. Remove
the override when PptxGenJS resolves a supported patched release directly.

### Jira adapter pin, 2026-09-24

The first-party `@pdaa/connectors-jira` adapter pins `jira.js` 6.2.0 and Zod
4.5.4 in the workspace lockfile. The published `jira.js` package declares MIT,
ships TypeScript declarations and supports Node.js 22+; the repository targets
Node.js 24. The adapter calls only project read, enhanced issue-search read and
issue read methods. Its SDK client remains private to this connector package.
No OAuth token store, live credential, webhook listener or source write is
introduced by this increment. Recheck the package, license and transitive
inventory during release/distribution review.

### Jira runtime Zod usage, 2026-09-24

`@pdaa/data` now directly declares the already pinned Zod 4.5.4 runtime
dependency for bounded OAuth credential, webhook and task-receipt validation.
The dependency register includes this consumer; no new external package or
licence is introduced by this runtime increment.
| Playwright | Browser testing/PDF rendering | Apache-2.0 | Proposed | Use published package | Keep browser images patched |
| MCP TypeScript SDK | Future MCP interface | Apache/MIT transition | Evaluate R5 | Use published package after licence review | No direct DB/connector bypass |
| Microsoft MarkItDown | Document extraction sidecar | MIT | Optional | Install as isolated Python package | Not in R1 |
| Langfuse | AI observability | MIT core, enterprise areas separate | Defer | Optional customer/self-hosted service | Use internal audit first |
| LangGraph JS | Agent graph | MIT | Defer | Add only through ADR | Not needed for explicit R1 flow |
| Mastra | Agent/workflow framework | Apache core, enterprise areas separate | Defer | Add only through ADR/legal review | Avoid R1 platform dependency |

## Runtime dependency entry template

```text
Package:
Version:
Repository:
Licence:
Purpose:
Runtime or development only:
Modified:
Notices:
Security owner:
Replacement path:
Approved by:
Review date:
```

## Prohibited without explicit approval

- GPL, AGPL, SSPL or Sustainable Use runtime code
- Repositories without a licence
- Enterprise-only directories from mixed-license projects
- Vendored copies of complete external repositories
- Git submodules used to bypass normal dependency review

## Foundation package adoption

EXEC-075 selects Nodemailer 10.6.4 (MIT-0) for the customer-hosted update
notification adapter. The published package supports Node 20 or later and
declares no runtime dependencies. Its use is limited to a configured SMTP
relay, one approved envelope recipient and a plain-text message carrying
the secure response link. MIT-0 is the MIT variant without an attribution
requirement. Preserve the publisher's license file and review the pinned
package in the distribution evidence. [Published package](https://registry.npmjs.org/nodemailer/10.6.4) [MIT-0 SPDX record](https://spdx.org/licenses/MIT-0.html)

The version table includes the dated security-patch decisions recorded below;
those entries do not inherit the original baseline review date.

Multer 2.3.0 (MIT) replaces the existing 2.2.0 NestJS transitive runtime dependency
through an exact reviewed override on 2026-09-09. The [publisher release](https://github.com/expressjs/multer/releases/tag/v2.3.0)
addresses the three High advisories newly reported by CI. Original published
package bytes and MIT notice remain unmodified; Node engine and runtime dependency
ranges are unchanged. The controller owns maintenance. Replace this override when
NestJS adopts a reviewed patched version, with fresh audit and packaged acceptance.

At the 2026-09-09 review the API had no multipart route. It now has a CSV upload
route with explicit field, part and file limits. The fieldArrayIndexLimit control
is opt-in. A dependency update and an audit pass do not prove arbitrary multipart
configurations safe. Exact metadata and ownership are recorded in
DEPENDENCIES.json and DEPENDENCY_OVERRIDES.json.

The 2026-10-27 candidate proposes published MIT packages Zod 4.6.6,
body-parser 2.4.0 and Multer 2.5.0 to address [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
[GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828) and
[GHSA-q7qp-rjg7-q26m](https://github.com/advisories/GHSA-q7qp-rjg7-q26m).
The latter two are exact transitive overrides, subject to compatibility checks and
replacement when upstream dependencies adopt reviewed patched versions. Preserve
the prior CSV and request-encoding boundaries. Npm integrity identifies published
package bytes; Zod's [release notes](https://github.com/colinhacks/zod/releases/tag/v4.6.6)
describe its separate Git and npm provenance identities. Full image, license,
vulnerability and signing review remain release gates.

Go 1.26.8 (BSD-3-Clause) is approved for the foundation Caddy build under the
delegated permissive-license policy on 2026-09-07. It replaces the embedded Go
runtime while retaining Caddy 2.11.4 (Apache-2.0), its published module graph and
standard HTTPS interface. Upstream source is downloaded in the build stage and
is not vendored into this repository. The controller owns updates and security
review; the replacement path is another reviewed Caddy/toolchain build behind the
same HTTPS interface. Original Go/Caddy notices are retained and hash-checked.
Exact build-image pins, sources, runtime paths and unresolved distribution review
are in [FOUNDATION_IMAGE_REGISTER.md](FOUNDATION_IMAGE_REGISTER.md).

On 2026-11-27 the Product Owner included the patch updates to PostgreSQL 17.12
and pgvector 0.8.7, Caddy 2.11.9, Go 1.26.11 and the pinned Alpine zlib and
OpenSSL packages.
The refreshed compiled inventory remains subject to independent review and the
packaged distribution checks. [Patch evidence plan](../04-delivery/exec-plans/EXEC-063-release-image-security-patches.md)

Development-only image evidence tooling is recorded in
[DISTRIBUTION_TOOL_REGISTER.md](DISTRIBUTION_TOOL_REGISTER.md). Syft 1.51.1 and
Grype 0.118.0 are checksum-pinned Apache-2.0 publisher executables; neither is a
runtime dependency or a shipped customer component.

Exact direct dependencies verified against publisher metadata on 2026-09-06. Runtime entries are approved for local foundation implementation under the delegated permissive-license policy. Full transitive notices, image inventory and vulnerability disposition remain release gates. No upstream source was copied or modified. The machine-readable record [DEPENDENCIES.json](DEPENDENCIES.json) includes consumers, owners and replacement paths.

| Published package                                                                          | Version | License      | Use         |
| ------------------------------------------------------------------------------------------ | ------- | ------------ | ----------- |
| [@eslint/js](https://registry.npmjs.org/%40eslint%2Fjs/10.0.1)                             | 10.0.1  | MIT          | Development |
| [@nestjs/common](https://registry.npmjs.org/%40nestjs%2Fcommon/11.2.3)                     | 11.2.3  | MIT          | Runtime     |
| [@nestjs/core](https://registry.npmjs.org/%40nestjs%2Fcore/11.2.3)                         | 11.2.3  | MIT          | Runtime     |
| [@nestjs/platform-express](https://registry.npmjs.org/%40nestjs%2Fplatform-express/11.2.3) | 11.2.3  | MIT          | Runtime     |
| [@nestjs/swagger](https://registry.npmjs.org/%40nestjs%2Fswagger/11.4.7)                   | 11.4.7  | MIT          | Runtime     |
| [@playwright/test](https://registry.npmjs.org/%40playwright%2Ftest/1.65.0) | 1.65.0 | Apache-2.0 | Development; paired browser verification |
| [@prisma/adapter-pg](https://registry.npmjs.org/%40prisma%2Fadapter-pg/7.10.0)             | 7.10.0  | Apache-2.0   | Runtime     |
| [@prisma/client](https://registry.npmjs.org/%40prisma%2Fclient/7.10.0)                     | 7.10.0  | Apache-2.0   | Runtime     |
| [@tailwindcss/vite](https://registry.npmjs.org/%40tailwindcss%2Fvite/4.3.3)                | 4.3.3   | MIT          | Development |
| [@tanstack/react-query](https://registry.npmjs.org/%40tanstack%2Freact-query/5.102.8)      | 5.102.8 | MIT          | Runtime     |
| [@types/node](https://registry.npmjs.org/%40types%2Fnode/24.0.0)                           | 24.0.0  | MIT          | Development |
| [@types/pg](https://registry.npmjs.org/%40types%2Fpg/8.23.1)                               | 8.23.1  | MIT          | Development |
| [@types/react](https://registry.npmjs.org/%40types%2Freact/19.2.18)                        | 19.2.18 | MIT          | Development |
| [@types/react-dom](https://registry.npmjs.org/%40types%2Freact-dom/19.2.7)                 | 19.2.7  | MIT          | Development |
| [@vitejs/plugin-react](https://registry.npmjs.org/%40vitejs%2Fplugin-react/5.2.0)          | 5.2.0   | MIT          | Development |
| [ajv](https://registry.npmjs.org/ajv/8.20.0)                                               | 8.20.0  | MIT          | Development |
| [ajv-formats](https://registry.npmjs.org/ajv-formats/3.0.1)                                | 3.0.1   | MIT          | Development |
| [deepmerge-ts](https://registry.npmjs.org/deepmerge-ts/8.0.0)                              | 8.0.0   | BSD-3-Clause | Development |
| [embedded-postgres](https://registry.npmjs.org/embedded-postgres/17.11.0-beta.19)          | 17.11.0-beta.19 | MIT          | Development |
| [eslint](https://registry.npmjs.org/eslint/10.10.0)                                        | 10.10.0 | MIT          | Development |
| [graphile-worker](https://registry.npmjs.org/graphile-worker/0.17.3)                       | 0.17.3  | MIT          | Runtime     |
| [jose](https://registry.npmjs.org/jose/6.2.12)                                             | 6.2.12  | MIT          | Runtime     |
| [js-yaml](https://registry.npmjs.org/js-yaml/5.3.0)                                        | 5.3.0   | MIT          | Development |
| [mysql2](https://registry.npmjs.org/mysql2/3.25.0)                                         | 3.25.0  | MIT          | Development |
| [nodemailer](https://registry.npmjs.org/nodemailer/10.6.4)                                  | 10.6.4  | MIT-0        | Runtime     |
| [oidc-client-ts](https://registry.npmjs.org/oidc-client-ts/3.5.0)                          | 3.5.0   | Apache-2.0   | Runtime     |
| [pg](https://registry.npmjs.org/pg/8.23.0)                                                 | 8.23.0  | MIT          | Runtime     |
| [prettier](https://registry.npmjs.org/prettier/3.6.2)                                      | 3.6.2   | MIT          | Development |
| [prisma](https://registry.npmjs.org/prisma/7.10.0)                                         | 7.10.0  | Apache-2.0   | Development |
| [react](https://registry.npmjs.org/react/19.2.8)                                           | 19.2.8  | MIT          | Runtime     |
| [react-dom](https://registry.npmjs.org/react-dom/19.2.8)                                   | 19.2.8  | MIT          | Runtime     |
| [reflect-metadata](https://registry.npmjs.org/reflect-metadata/0.2.2)                      | 0.2.2   | Apache-2.0   | Runtime     |
| [rxjs](https://registry.npmjs.org/rxjs/7.8.2)                                              | 7.8.2   | Apache-2.0   | Runtime     |
| [tailwindcss](https://registry.npmjs.org/tailwindcss/4.3.3)                                | 4.3.3   | MIT          | Development |
| [typescript](https://registry.npmjs.org/typescript/5.9.3)                                  | 5.9.3   | Apache-2.0   | Development |
| [typescript-eslint](https://registry.npmjs.org/typescript-eslint/8.69.0)                   | 8.69.0  | MIT          | Development |
| [vite](https://registry.npmjs.org/vite/7.3.8)                                              | 7.3.8   | MIT          | Development |
| [vitest](https://registry.npmjs.org/vitest/4.1.11)                                         | 4.1.11  | MIT          | Development |
| [zod](https://registry.npmjs.org/zod/4.6.6)                                                | 4.6.6   | MIT          | Runtime     |

## Web transfer-tool exclusion, 2026-09-08

The next web packaging increment removes the existing unused curl/libcurl
dependency closure; it adds no runtime package or license adoption. The exact
removed set and retained shared components are recorded in
[FOUNDATION_IMAGE_REGISTER.md](FOUNDATION_IMAGE_REGISTER.md). Require matching
runtime and all-layer evidence before acceptance. Remaining OS/transitive license
and original-notice review obligations remain open.

## Compiled Go attribution inventory, 2026-09-08

The machine-readable [Caddy module inventory](../../scripts/distribution/caddy-modules.json)
registers every compiled non-stdlib module with its exact version, compiled h1
and original attribution paths, sizes and hashes. All entries are
**review-required** before distribution.
Consumer: the foundation HTTPS gateway. Owner: implementation controller for
maintenance and security, with legal/product review before commercial distribution.
Replacement path: a reviewed Caddy/module/toolchain build behind the same HTTPS
interface; any module or notice pin change requires independent review.

The original notice files cover the full source modules. For example, the existing
zeebo/blake3 source includes CC0, quic-go's assets notice has logo/trademark terms,
and nebula's Windows Wintun subtree has a separate prebuilt-DLL agreement. Their
presence in source archives does not establish that the associated platform/asset
code is in the Linux binary. Applicability and license choice remain explicit
review work; no new source code or DLL is copied into the product by collection.
Generated data, source headers, complete Go standard-library attribution and all
other OS/npm/native components require their own review.

Source authenticity and collection limits are recorded in ADR-014 and
DISTRIBUTION_EVIDENCE_VALIDATION.md. The helper reuses the pinned Go compiler and
standard library only; it adds no dependency, service or runtime executable.

## Existing npm notice attribution, 2026-09-08

The [npm notice policy](../../scripts/distribution/npm-notices.json) records four
existing locked packages; it is an attribution evidence baseline, not new adoption
or final license approval. Original publisher tarball integrity was matched to
the exact lockfile, and selected file bytes were compared with immutable image
digests before implementation. Collection preserves those originals without
network enrichment or changes to installed package files.

| Existing package       | Original notice                          | Consumers                                | Publisher source                                                          |
| ---------------------- | ---------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------- |
| @tokenizer/token 0.3.0 | README.md containing original MIT notice | API                                      | [version metadata](https://registry.npmjs.org/%40tokenizer%2Ftoken/0.3.0) |
| pg-types 2.2.0         | README.md containing original MIT notice | API, worker, operations                  | [version metadata](https://registry.npmjs.org/pg-types/2.2.0)             |
| pgpass 1.0.5           | README.md containing original MIT notice | API, worker, operations                  | [version metadata](https://registry.npmjs.org/pgpass/1.0.5)               |
| rxjs 7.8.2             | LICENSE.txt, Apache-2.0 publisher notice | API, including five embedded entrypoints | [version metadata](https://registry.npmjs.org/rxjs/7.8.2)                 |

Owner: implementation controller for maintenance and source-evidence updates;
legal/product review remains required for commercial distribution. Replace or
upgrade these packages only through their existing consumer boundaries and a
reviewed lock/policy update. No package upgrade or licence choice is made here.
The policy separately pins root/entrypoint manifest hashes, target coverage and
original notice hashes. README capture and explicit RxJS parent attribution close
the twelve identified evidence gaps only; complete npm/source-header/OS/native
attribution and the remaining security/signing gates stay open.

## Node binary and component source coverage

The [Node policy](../../scripts/distribution/node-components.json) records the
Node 24.22.3 binary, exact process metadata, eleven reviewed original
source-file hashes and the complete original notice partition. The source commit
is `e63cab040c09d43ceef8cb35508c40044614e906`. Each file record includes its
publisher source URL.

The 29 metadata keys comprise the runtime, 21 versioned libraries, two ABI/API
values, three ICU-related data values and two empty disabled QUIC values. Eighteen
versioned libraries and the two disabled keys map to original source sections;
nbytes, ncrypto and sqlite have no literal section in the root notice and remain
unresolved. ABI/data keys are not application packages. Built-in undici, for
example, must not borrow the identity or notice of an application npm dependency.

The notice retains all 44 top-level source sections, including 24 without their
own version keys. They include source tools/tests, removed package-manager
material and in-tree libraries; source presence or an absent version key does not
settle shipped membership. Full source/header/platform/data applicability and
component notices remain explicit review work. Runtime metadata and reviewed
source hashes do not establish a reproducible source-to-binary build.

Consumers: API, worker and operations. Owner: implementation controller for
maintenance/source evidence; legal/product approval remains required before
commercial distribution. Replacement path: a separately reviewed Node/base-image
update through existing runtime boundaries with fresh binary/metadata/notice pins
and complete immutable acceptance. No source archive or new library is copied
into customer images by this evidence increment.

## Node supplemental source notices

The [supplemental policy](../../scripts/distribution/node-supplemental.json)
pins four original files at the same Node source commit and 150 notice outputs for
the existing API, worker and operations binary. Full original sources are
authenticated in a build stage; final images contain only notice bytes and index.

| Existing component | Original source observation                                                                                                                       | Packaged evidence                                                                     | Remaining review                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| nbytes 0.1.4       | Original `deps/nbytes/LICENSE` headed MIT License, crediting Node.js                                                                              | Complete original 1,064-byte file                                                     | Component/source applicability and full distribution review |
| SQLite 3.54.1      | Original copyright-disclaimer/blessing and public-domain language in amalgamation/header comments                                                 | 149 complete original comment extracts, 145,431 bytes, retaining separate occurrences | Conditional/platform/header and actual linked composition   |
| ncrypto 0.0.1      | No component-specific notice in its seven-file subtree; README describes Node-internal extraction, with an OpenSSL formatting reference in source | Explicit unresolved supplemental status; no borrowed notice                           | Determine original attribution and applicability            |

The policy records exact publisher URLs, full parent-source sizes/SHA-256, output
ranges and hashes. Original text is not rewritten into a synthetic licence.
Embedded examples remain inside original comment wrappers. Independent source
checks establish byte correspondence, not legal acceptance, signed execution or
a reproducible build. Existing root-notice gaps remain separately recorded.

Owner: implementation controller for source maintenance and implementation;
legal/product review remains required for distribution. Replacement/recovery is
a reviewed Node/source-policy update or packaging revert with fresh immutable
acceptance.

## Observed Node native resource table

The [resource policy](../../scripts/distribution/node-resources.json) records the
binary's 392 string resources and one own undefined `configs` property, including
descriptors and lossless UTF-8 sizes and digests. The collector runs a fixed
bounded probe in API, worker and
operations; independent inspection reproduced every observation. Resource bodies
are neither evaluated nor redistributed as new source files.

Punycode.js, caja, rimraf, node-fs-extra, on-exit-leak-free and sonic-boom original
notice paths have seven candidate resource identifiers. These remain path/name
relationships requiring source applicability review. The existing full root
notice and supplements remain intact; no absent, executed or legally accepted
classification follows from this probe. ncrypto and native/tool/generated-source
membership remain unresolved. Owner and recovery remain the implementation
controller and a reviewed evidence-policy revert with fresh validation.

## Selected Node source and resource originals

The [source policy](../../scripts/distribution/node-resource-sources.json) records
seven exact JavaScript originals at the same reviewed Node commit. Independent
checks authenticated complete original sizes, SHA-256 and Git blob SHA-1 from
retained GitHub metadata/raw files. All seven original size/SHA-256 pairs match
the independently observed resources, totaling 79,252 bytes without normalization.

The selected paths are `lib/punycode.js`, `lib/internal/freeze_intrinsics.js`,
`lib/internal/fs/rimraf.js`, both `lib/internal/fs/cp/cp.js` and `cp-sync.js`,
`lib/internal/process/finalization.js`, and
`lib/internal/streams/fast-utf8-stream.js`. The corresponding six original notice
sections remain unchanged. A deterministic source bundle allows offline replay;
source material is evidence only and stays outside customer images and execution.

No dependency is adopted or upgraded and no licence choice is made. Selected-file
byte correspondence does not establish execution, complete component coverage,
source-build reproducibility or licence compatibility. All 24 residual identities
remain; ncrypto, native/tool/generated-source coverage and complete distribution
review are unresolved. Owner: implementation controller for source-pin maintenance
and replay. Recovery: reviewed preparation/evidence-policy revert and fresh checks.

## Development brace-expansion security patch, 2026-09-30

NFR-MNT-004: the required hosted audit gate identified existing development-only
brace-expansion 5.0.9 through minimatch. Pin the publisher's MIT 5.0.11 security
patch for [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7)
and [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p).
The [publisher package](https://github.com/juliangruber/brace-expansion/blob/v5.0.11/package.json)
retains Node 20 or >=22 and balanced-match ^4.0.2. Review the registry tarball
integrity and actual lock graph through frozen-install/full hosted checks before
merge. Register this exact override in DEPENDENCIES.json and DEPENDENCY_OVERRIDES.json.
No first-party source or runtime dependency is newly adopted; remove the override
when reviewed upstream development tooling incorporates the patch. No release
security disposition or commercial/customer gate is waived.

## XLSX API multipart intake

The XLSX upload boundary uses Busboy 1.6.0 (MIT), already present in the locked
Multer graph. The API now pins it directly to count complete request bytes
before forwarding them into the multipart parser. The API holds a local
intake lease through parser and workbook settlement. The independent decoder
continues to own workbook interpretation. The package inventory records the
runtime pin and the MIT TypeScript declarations. Independent exact-candidate
review and packaged checks are required before release.

## Required CI dependency patches, 2026-10-21

NFR-MNT-004 / CI-MNT-004: normal PR #110 CI found three existing blocking package
versions. Independent design review approved these minimal published patches:

| Package | Exact patch | Declared license | Use | Primary advisory |
|---|---|---|---|---|
| proxy-addr | 2.0.8 | MIT | API runtime through Express | [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) |
| source-map-js | 1.2.2 | BSD-3-Clause | Development/build tooling | [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) |
| Vite | 7.3.7 | MIT | Development/build tooling | [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm) |

Registry identity, Node engine compatibility, declared license and tarball integrity
were checked from original publisher metadata. Exact SRI values are recorded in
DEPENDENCIES.json and must match the fresh lock/install. Original installed license
files were inspected and retained locally: proxy-addr MIT original 1,094 bytes
(`a7996721249a136fbcfc1c201bcb5f414f38a701d4a24f28abe65e16cfcce813`),
source-map-js BSD original 1,526 bytes
(`6cb0631f71c7749763fd3dd1d5bee52dd1070ec17f2edc1710079ad070bd2fbd`),
and Vite license/notices original 101,176 bytes
(`a77a1c089806b39ad339535bdf3677f636c91d96693e8ad7b11fe733f650ea64`).
Fresh pnpm 11.19.0 frozen installation passed and registry/lock SRI identities match.
The unchanged high-severity audit passed with zero high/critical and four moderate
findings. Fresh actual build/lint/typecheck and 1,804-unit-test validation passed;
both independent reviewers approve dependency candidate `97c341c`. Final immutable
record review and hosted/customer CI remain gates. The Vite
direct pin and all three transitive overrides are explicit. Other adoption decisions
and all release/security/distribution holds are preserved. The runtime patch adds
no new trust-proxy configuration or authorization rule; first-party scope checks
remain required. Initial CI recorded six moderate findings; the refreshed graph
reports four. No commercial/security release disposition is inferred from either
count. Owner: implementation controller. Recovery is a
reviewed manifest/lock/register revert and rebuild, with no database rollback.

## Temporary Picomatch development override, 2026-11-18

NFR-MNT-004 / AC-MNT-004 / CI-MNT-004. The published MIT fork
`@ryotsu/picomatch@4.0.7-a` is the exact, development-only replacement for
`picomatch@4.0.7` under
[ADR-016](../03-architecture/adr/ADR-016-PICOMATCH-TOOLCHAIN-SECURITY-OVERRIDE.md).
The adoption record binds the publisher, source commit and tarball integrity.
The [third-party notice](../../THIRD_PARTY_NOTICES.md#picomatch-development-tooling-2026-11-18)
links the original MIT license. Preserve the normal audit, frozen install and
packaged validation. The implementation controller owns the pin and its removal
once an upstream fix passes the same checks. Complete distribution review remains
required.
