# Support and Upgrades

## Support scope

Standard maintenance should cover:

- Product defect correction
- Security fixes
- Supported connector compatibility
- Minor-version upgrades
- Release notes
- Deployment images
- Migration scripts
- Documentation updates
- Defined support hours

## Exclusions unless contracted

- Customer infrastructure operation
- Unsupported database or runtime
- Unreviewed source modifications
- Customer network or identity defects
- Third-party outage
- New connector
- Major customer-specific workflow
- Data cleansing
- Historical migration
- Major-version implementation
- Premium response time

## Version policy

Example:

- Current major version: full support
- Previous major version: security and critical fixes for defined period
- Older versions: upgrade assistance only
- Patch versions: backward-compatible defect/security fixes
- Minor versions: backward-compatible features and connector updates
- Major versions: may include migration and commercial upgrade terms

## Upgrade package

Each supported release includes:

- Image digest and signature
- SBOM
- Third-party notices
- Compatibility matrix
- Migration scripts
- Preflight checks
- Backup requirement
- Upgrade steps
- Validation steps
- Recovery/rollback instructions
- Known issues

## Verify a signed release offline

Use a trusted copy of the release verifier. Obtain the expected release ID
and the release authority's Ed25519 public-key fingerprint through the
customer's established trust channel. The fingerprint is the lowercase
SHA-256 digest of the public key's DER SubjectPublicKeyInfo. Obtain the
matching public key as a PEM public-key file.

Place the distribution evidence in its usual `artifacts/` layout. The
release authority supplies a separate approval directory containing
`approval.json`, its detached binary Ed25519 signature `approval.sig`, and
four reviewed records named `inventory-review.md`, `license-notice-review.md`,
`vulnerability-dispositions.md`, and `distributed-layer-review.md`.

The release authority signs the exact UTF-8 approval bytes after collecting
the required product, legal and security decisions. The JSON has
`schemaVersion` set to `1`, `purpose` set to `pdaa-release-approval`, `release`
set to the release ID, and `evidenceSha256` set to the SHA-256 of the exact
`distribution-evidence.json` bytes. The `reviews` object maps each of the four
review basenames without the extension to its file SHA-256. The `images`
object maps `api`, `worker`, `web`, `operations` and `database` to the exact
platform manifest digests, including the `sha256:` prefix. Keep the original
manifest bytes and digest when publishing or mirroring an image.

Run this check from the checkout root before installing or upgrading.

```sh
pnpm distribution:check --release-approval /path/to/approval /path/to/authority.pem FINGERPRINT RELEASE_ID
```

Use the returned image digests in the customer's Compose image references.
The verifier authenticates the approval, release ID and evidence bytes,
then checks the review files, exact single-platform manifest from both
scan scopes and original evidence. It evaluates scanner database freshness
at the signed evidence collection time, so the archived release can still
be verified later. The command works offline. A missing file, mismatch,
or signature from a different key fails verification.

## Connector compatibility

API providers change over time. Annual maintenance is required to fund:

- Authentication changes
- Endpoint changes
- New rate limits
- Field and schema changes
- Webhook changes
- Security requirements
- Deprecation handling

## Support diagnostics

Provide a redacted support bundle containing:

- Product version
- Configuration schema version
- Migration version
- Health state
- Connector error classes
- Job failures
- Correlation IDs
- Sanitized logs
- No secrets
- No unrestricted project data by default

## Project update cadence migration

The cadence migration only adds defaults-backed columns to immutable project-update policy revisions. Historical revisions start with no reminders, no escalation recipient and no quiet-hours interval. Roll back an application by deploying code that ignores these columns; preserve the additive schema and revision data for a forward fix. Do not edit prior migration files or rewrite immutable policy revisions.

Schedule previews are transient. They do not enqueue work or send messages. A denied or stale-revision preview requires the administrator to assess the current policy and confirm the PM responsibility and current project or portfolio read grant before retrying.
