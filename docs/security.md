# Security design and threat model

This document describes what Reimg protects, where the trust boundaries are, and which controls address each threat. The architecture decisions behind the controls are in [decisions/](decisions/); the full Phase 1 analysis, including sources, is in [phase-1-report.md](phase-1-report.md). That historical analysis describes the earlier split-container design; the default-deployment boundary in the next section reflects the current source configuration, not a new test result.

In the tables, "Project §…" refers to the sections of the [project brief](project-brief.md).

## Owner decisions that shape the threat model

- **No antivirus scanning; uploads restricted to images** (ADR 0014). Deviation from OWASP ASVS 5.0 requirement 5.4.3, compensated by magic-byte and decoder allowlists, header checks before decoding, mandatory re-encoding, and sandboxed decoding.
- **Anonymous uploads** (ADR 0015), compensated by loopback port publishing, rate limits, queue caps, and short-lived one-time downloads.
- **HEIC/HEIF decoding for input only** (ADR 0016), contained by libheif security limits and the per-job sandbox; it can be disabled with `PIXSHEAF_DISABLE_FORMATS=heif`. There is no HEIC/HEIF output and no x265 encoder. ICO and SVG are additional outputs.
- **Private job transport in the default single container** (ADR 0007, amended by the current deployment): the API and worker supervisor run in one `pixsheaf` container from `ghcr.io/benerages/reimg` and use a private Unix socket. They share the container network namespace. The old read-only socket volume and network-isolated worker were validated for the legacy dual-container design on 2026-11-27; that validation does not apply to the default deployment.

## Default deployment boundary

The default `compose.yaml` has one service, `pixsheaf`, not separate API and worker containers. The API and worker supervisor processes share the container's network namespace, PID namespace, UID/GID, and writable tmpfs mounts. Their job transport is a pathname Unix socket in `/run/pixsheaf/private`, with a mode-0700 directory and mode-0600 socket. This private socket is not a network listener, but it is not mutual authentication between the two supervisors.

**Remaining boundary:** a compromised worker supervisor is not separated from the API supervisor by a network namespace. It may be able to reach the API through the shared network stack or interfere with same-UID processes and files, subject to the container's other controls. Do not describe the default worker supervisor as having no network, and do not use the legacy worker's no-egress test as evidence for this deployment. The legacy `compose.upstream.yaml` and related compatibility files retain the old dual-container arrangement only when explicitly selected.

Each individual file is still handled by a separate job process. Before reading input or starting native decoding, that child applies rlimits, Landlock, `no_new_privs`, and seccomp. The seccomp policy denies socket/connect and exec syscalls; Landlock restricts filesystem access and, where supported, network and signal scoping. Job input and output travel over pipes: `RLIMIT_FSIZE=0` prevents regular-file writes and Landlock exposes only approved read-only paths. Thus the per-job child has network-system-call and filesystem-write boundaries even though its supervisor shares the container network namespace. Container non-root UID, dropped capabilities, read-only root, tmpfs `noexec`, memory/process limits, and optional gVisor remain separate layers. The default Compose file does not configure a custom container-wide seccomp profile; the seccomp filter described here is applied by each job process.

## SVG output

SVG is **output only**; uploads are rejected by the input magic-byte allowlist. The official VTracer 1.0.0 Rust staticlib is linked through CGO and called inside the existing per-job sandbox—no VTracer CLI, external helper process, or external service is used. The `color`, `mono`, and `pixel` modes process the already-processed first frame as 8-bit sRGB. Color and pixel modes preserve alpha when present; mono composites onto white and emits an opaque white background. Animated inputs are vectorized from that first frame only.

The controlled serializer emits only `svg` and `path` elements, a fixed XML namespace and numeric root dimensions/viewBox, numeric path data, hexadecimal `fill` colors, numeric `fill-opacity`, and `shape-rendering="crispEdges"` on the root when any shape has partial alpha. SVG always uses sRGB and never copies EXIF, XMP, GPS, or other source metadata, regardless of the metadata-keeping option. Hard limits are 4,000,000 pixels, 16 MiB (16,777,216 bytes) of serialized SVG, 100,000 shapes, and 2,000,000 path commands. Alpha-preserving mosaic processing additionally limits alpha regions to 100,000 and summed region-mask storage to 64 MiB (67,108,864 bytes). The operator's per-file output limit can lower, but not raise, the native byte cap; the job timeout and job memory limit also apply. Alpha mosaics have an early complexity preflight; the non-alpha upstream tracing pipeline does not have an equivalent early bound, so the job resource limits remain necessary.

## Decoders, not the API, carry the security risk

The CVE and incident discussion below is retained as historical background from the earlier analysis; it was not revalidated for this documentation update and is not a statement of the current image's patch level.

**The HEIF/HEVC chain has the most CVEs by far.** Debian lists about 40 libheif CVEs for 2025–2026. One of them, CVE-2026-120208, is a heap overflow fixed in **1.23.3** that Red Hat titles as arbitrary code execution ([Debian libheif](https://security-tracker.debian.org/tracker/source-package/libheif), [Red Hat 2565445](https://bugzilla.redhat.com/show_bug.cgi?id=2565445)). In libde265, CVE-2026-49346 lets a crafted SPS make the decoder allocate about 1 KB and then write about 4 GB (CVSS 7.1, fixed in 1.1.0) ([OSV](https://osv.dev/vulnerability/CVE-2026-49346)). Grid and overlay items amplify dimensions: CVE-2025-68431 is an `iovl` overlay over-read fixed in libheif 1.21.0 ([OSV](https://osv.dev/vulnerability/CVE-2025-68431)). **libvips itself** received hardening in every 8.18 point release. CVE-2026-33327 is a heap overflow in `vipsload` fixed in 8.18.1. Release 8.18.6 marks heifload as untrusted when libvips is built against libheif < 1.23.2, and 8.18.7 does the same for jp2ksave ([Debian CVE-2026-33327](https://security-tracker.debian.org/tracker/CVE-2026-33327), [ChangeLog](https://raw.githubusercontent.com/libvips/libvips/master/ChangeLog)). The operation-blocking API Reimg depends on had its own bug: CVE-2025-59933 is an over-read in `vips_operation_block_set` in libvips ≤ 8.17.1 ([VulDB](https://vuldb.com/vuln/326340)). **libjxl** CVE-2026-1837 writes out of bounds only when lcms2 is the color management engine, and it is fixed in 0.13.0 ([Debian](https://security-tracker.debian.org/tracker/CVE-2026-1837)). **lcms2** CVE-2026-42798 is fixed in 2.19, and **libjpeg-turbo** CVE-2026-75466 affects 3.2.0 ([lcms2](https://security-tracker.debian.org/tracker/source-package/lcms2), [libjpeg-turbo](https://security-tracker.debian.org/tracker/source-package/libjpeg-turbo)). libwebp's CVE-2023-4863 is the precedent showing these bugs get exploited: it is in CISA's Known Exploited Vulnerabilities catalog ([OSV](https://osv.dev/vulnerability/CVE-2023-4863)).

**Distribution packages and build provenance must be checked for the image actually deployed.** The legacy `deploy/docker/worker.Dockerfile` builds pinned libvips and codec sources for the old dual-container worker (ADR 0018). The current default root `Dockerfile` instead uses Debian trixie's packaged libvips, libheif, libde265, dav1d, and libaom in the single Reimg image. Consequently, the patched-version assertions and source-build rationale in the historical discussion in the previous paragraphs describe the legacy worker and must not be presented as verified properties of the default image. Operators should inspect the current image SBOM and package versions and track Debian security updates; no current default-image codec audit is claimed here.

**The bindings are attack surface too.** In October and November 2026, vipsgen fixed freeing a blob that libvips owns (#171) and narrowing blob lengths to 32 bits (#178) ([vipsgen commits](https://github.com/cshum/vipsgen/commits/main)). In September 2026, govips fixed three cgo bugs, including a double unref (#549) ([govips commits](https://github.com/davidbyttow/govips/commits/master)). A large or crafted input can reach both kinds of bug, so the binding runs inside the sandbox. OpenAPI codegen has a similar history: oapi-codegen v2.7.1 through v2.8.2 fixed Go code injection in generated code ([releases](https://github.com/oapi-codegen/oapi-codegen/releases)).

**Mutable tags and fresh releases are the supply-chain attack vector.** In March 2026 the Trivy ecosystem was compromised (CVE-2026-33634). Attackers published malicious Trivy v0.69.4 binaries and images, force-pushed `trivy-action` tags 0.0.1–0.34.2, and replaced `setup-trivy` tags. Users who referenced images by digest or built from source were not affected ([GHSA-69fq-xp46-6x23](https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23)). The malicious artifacts were available for only hours. On 2026-05-11, "Mini Shai-Hulud" poisoned the pnpm cache through a `pull_request_target` workflow and stole OIDC tokens. It published 84 malicious artifacts across 42 `@tanstack/*` packages **with valid provenance**, ran a `prepare` hook from an optional git dependency, and persisted through `.claude/settings.json` (CVE-2026-45321). That followed Shai-Hulud (September 2025, more than 500 packages) and Sha1-Hulud 2.0 (November 2025) ([Snyk](https://snyk.io/blog/tanstack-npm-packages-compromised)). Three conclusions follow. Provenance alone does not establish trust. A release-age delay of several days would have avoided every one of these incidents. And `pull_request_target` must never be used. GitHub now blocks it by default for public repositories from **2026-12-02** ([changelog](https://github.blog/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2)).

## STRIDE threat model

### Assets

| ID | Asset | Why it matters |
|---|---|---|
| A1 | Uploaded images and their metadata (EXIF GPS, XMP) | Personal data under the Swiss FADP and the EU GDPR; confidentiality between clients |
| A2 | Processed outputs and download tokens (job IDs ≥ 128 bits) | Anyone holding a token can retrieve the output |
| A3 | Worker, API, and host integrity | A decoder or vectorizer RCE is a likely compromise; the default supervisors also share a network namespace |
| A4 | Service availability (CPU, RAM, queue) | Pixel, ZIP, and frame bombs; queue flooding |
| A5 | Logs and metrics | Must not contain file contents, original names, or plaintext IPs |
| A6 | Release artifacts (images, SBOM, signatures, CI secrets, OIDC identity) | Supply-chain attacks against every downstream self-hoster |

### Trust boundaries

| TB | Boundary | Crossing | Notes |
|---|---|---|---|
| TB1 | Browser → reverse proxy | HTTPS | Untrusted client; anonymous by default (ADR 0015) |
| TB2 | Reverse proxy → API | HTTP on an internal network or 127.0.0.1 | `X-Forwarded-For` is trusted only from `PIXSHEAF_TRUSTED_PROXIES` |
| TB3 | API ↔ worker supervisor socket | Pathname Unix socket in a private tmpfs directory | Default single container: both supervisors share a network namespace and UID; socket permissions are not mutual authentication. Legacy compatibility deployment: separate containers and shared volume |
| TB4 | Worker supervisor → per-job child | fork/exec, pipes | The child applies rlimits, no_new_privs, Landlock, and seccomp before it decodes anything; socket/connect syscalls are denied |
| TB5 | Child Go code → libvips, codecs, and VTracer (CGO/Rust staticlib) | In-process C/Rust | **The real hostile parse.** Treated as compromised; native code runs in the job sandbox |
| TB6 | CI → registry → self-hoster | OCI images; signing configured in the release workflow | The workflow is configured for cosign signing, SBOM, and provenance; users should verify a published release by digest using its release notes |

### Threats and mitigations

ASVS references are to **OWASP ASVS 5.0 chapter V5 (File Handling)** ([ASVS 5.0 V5](https://github.com/OWASP/ASVS/blob/master/5.0/en/0x14-V5-File-Handling.md)). Requirements not in V5 map to sections of the project instructions. The full Level 2 review of all ASVS chapters is in [asvs-review.md](asvs-review.md).

**Spoofing**

| ID | Threat | Mitigation | Requirement / ASVS |
|---|---|---|---|
| S1 | A client spoofs `X-Forwarded-For` to evade per-IP limits | Honor XFF only from configured trusted proxies; otherwise use the socket peer address | Project §HTTP (rate limiting) |
| S2 | Cross-site request starts jobs (CSRF) | Same-origin check plus a CSRF token on state-changing requests; CORS off | Project §HTTP |
| S3 | A compromised worker supervisor impersonates the API or a fake process listens on the socket | Default: one private socket, mode 0600 in a mode-0700 directory, same non-root UID; this does not authenticate the two same-UID supervisors or isolate their shared network namespace. Legacy: API-owned socket on a volume mounted `noexec,nosuid,nodev`, read-only for the old worker | Current single-container boundary; ADR 0007 for legacy design |
| S4 | A tampered base image or action is substituted | Base images and actions are pinned by digest/SHA. The release workflow is configured to sign the Reimg index with keyless cosign; verify a published image using that release's notes. The current runtime is Debian trixie-slim, not distroless | Project §Supply chain; ADR 0013 |

**Tampering**

| ID | Threat | Mitigation | Requirement / ASVS |
|---|---|---|---|
| T1 | Zip Slip (`../`, absolute paths, symlinks) in an uploaded ZIP | ZIPs are unpacked only inside the worker sandbox with pure-Go `archive/zip` (ADR 0022); entry paths are cleaned per segment and used only for output names, never for file system paths; symlinks, encrypted entries, and nested archives fail individually | **5.3.2, 5.3.3 (L3), 5.2.5 (L3)** |
| T2 | Polyglot or disguised file (wrong extension or Content-Type) | Detect type from magic bytes against an allowlist; fully decode and re-encode; serve only the re-encoded bytes with a fixed `Content-Type`, `nosniff`, and `attachment` | **5.2.2**; [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) |
| T3 | Pipeline or preset JSON injects oversized or unexpected parameters | JSON Schema 2020-12 with `additionalProperties: false`; limits on steps, dimensions, and watermark size | Project §Input; ADR 0009 |
| T4 | A compromised worker tampers with other jobs' data or API state | Job payloads stream over pipes/socket rather than shared files; each child has Landlock filesystem restrictions. **Residual:** same-UID supervisors and their shared tmpfs/network namespace are not strongly separated in the default container | ADR 0006/0007; current single-container boundary |
| T5 | Dependency or Action tag hijack (as with Trivy and TanStack) | SHA pins plus `actions.lock`; `--frozen-lockfile`; 7-day minimum release age; `blockExoticSubdeps`; `allowBuilds` allowlist | Project §Supply chain; ADR 0013 |
| T6 | A compromised job process signals (kills) other jobs of the same worker | Landlock signal scoping (ABI ≥ 6, Linux 6.12); the worker logs a warning at startup when the kernel lacks it. seccomp cannot deny `kill` or `tgkill`, because the Go runtime signals its own threads with them | ADR 0006 |

**Repudiation**

| ID | Threat | Mitigation | Requirement / ASVS |
|---|---|---|---|
| R1 | Abuse cannot be traced, but logging IPs would violate privacy | Structured JSON logs with a keyed hash or truncated IP, job ID, outcome, and reason code; never file names or contents | Project §Data and logs |
| R2 | A release cannot be tied to a source commit | The release workflow is configured with `attest-build-provenance`, cosign keyless signing by digest, and SBOM generation; no current release artifact was verified for this document update | Project §Supply chain |

**Information disclosure**

| ID | Threat | Mitigation | Requirement / ASVS |
|---|---|---|---|
| I1 | GPS and EXIF leak in outputs | Strip metadata by default; keeping it is opt-in per pipeline, except SVG output never copies EXIF, XMP, or GPS metadata | Project §Image features |
| I2 | Another client guesses or replays a download | Random IDs of at least 128 bits; each download works once and is then deleted; sets expire on timeout | Project §HTTP |
| I3 | Header injection or Unicode tricks through the download file name | Sanitize the rename output; set `Content-Disposition` per RFC 6266 with `filename*` | **5.4.1, 5.4.2** |
| I4 | A compromised decoder or vectorizer exfiltrates data | The per-job child denies `socket` and `connect` with seccomp; Landlock forbids TCP where supported (ABI ≥ 4) and scopes abstract Unix sockets (ABI ≥ 6). **Residual:** the default worker supervisor shares the API container's network namespace; only the legacy compatibility worker uses `network_mode: none` ([Landlock docs](https://docs.kernel.org/userspace-api/landlock.html)) | Project §Processing isolation; current deployment boundary |
| I5 | Cross-job leakage through the libvips cache or a long-lived process | One process per job; `vips_cache_set_max(0)` (vipsgen's default) ([vipsgen util.go](https://github.com/cshum/vipsgen/blob/main/vips/util.go)) | ADR 0006/0008 |
| I6 | XSS through UI or SVG | SVG uploads are rejected; generated SVG uses the restricted serializer above and is downloaded as an attachment with `nosniff` and CSP. The UI also has strict CSP without `unsafe-inline`; Svelte 5 no longer injects `<style>` for transitions ([svelte#6662](https://github.com/sveltejs/svelte/issues/6662)) | Project §HTTP; ADR 0010 |
| I7 | CI secrets or OIDC tokens are stolen | No `pull_request_target`; `permissions` default read; harden-runner and separate caches are configured in the workflows. Review the current workflow because individual jobs use different egress settings | ADR 0013; current workflow configuration |

**Denial of service**

| ID | Threat | Mitigation | Requirement / ASVS |
|---|---|---|---|
| D1 | Pixel flood or decompression bomb | Load the header only and check width × height × pages (canvas size, not tile size) before decoding; keep libheif security limits on ([libheif README](https://raw.githubusercontent.com/strukturag/libheif/master/README.md)); never pass `unlimited` | **5.2.1, 5.2.6 (L3)**; [libvips checklist](https://www.libvips.org/API/current/developer-checklist.html) |
| D2 | Animation and frame bombs (GIF, WebP, AVIF) | Cap frames; reload with a page limit (the imagor pattern ([processor.go](https://github.com/cshum/imagor/blob/master/processor/vipsprocessor/processor.go))); adopt the multipage height limits in libvips 8.18.8 when released | **5.2.6** |
| D3 | ZIP bomb | Check entry count, per-entry and total uncompressed size counted from bytes actually read, and compression ratio, before and during extraction | **5.2.3** |
| D4 | A progressive JPEG uses far more RAM (about 4 GB versus 72 MB for baseline) | Route progressive or interlaced files to a low-priority queue, or apply a lower pixel cap ([checklist](https://www.libvips.org/API/current/developer-checklist.html)) | 5.2.1 |
| D5 | Queue flooding by one client | Global and per-client concurrency caps; a cap on open job sets per client; per-client caps on parallel uploads and queued files; storage counted by bytes received, not reserved up front (ADR 0022, amendment 2026-11-30); HTTP 429/503 with `Retry-After`; fair round-robin scheduling | **5.2.4 (L3)**; Project §Resource control |
| D6 | Slowloris attacks or oversized bodies | `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout`, and `IdleTimeout`; `MaxBytesReader` on every upload | 5.2.1 |
| D7 | Runaway decode (CPU or RAM) | Wall-clock SIGKILL of the child's process group; `RLIMIT_CPU` and `RLIMIT_DATA` (not a total-RSS `RLIMIT_AS` limit); container `mem_limit` and `pids_limit` as the backstop | Project §Processing isolation |

**Elevation of privilege**

| ID | Threat | Mitigation | Requirement / ASVS |
|---|---|---|---|
| E1 | RCE in a decoder or vectorizer (libheif, libde265, libjxl, libwebp-class bugs, VTracer) | Input allowlist plus `VIPS_BLOCK_UNTRUSTED`; per-job seccomp/Landlock/rlimits sandbox for decoding and VTracer; no SVG input. Verify codec versions in the deployed image SBOM: the pinned legacy source-build versions do not establish the default Debian-based image's patch level | Project §Input; ADR 0008/0018; current image distinction |
| E2 | Escape from the child into the container | `no_new_privs`; Landlock exposes approved read-only paths and no writable per-job directory; `RLIMIT_FSIZE=0` blocks regular-file writes; seccomp denies `execve`/`execveat`; `RLIMIT_CORE=0` | ADR 0006; current sandbox code |
| E3 | Escape from the container to the host | Non-root UID 10001, `cap_drop: [ALL]`, read-only root filesystem, `no-new-privileges`, and optional gVisor ([gVisor](https://raw.githubusercontent.com/google/gvisor/master/README.md)). The default Compose file has no custom container-wide seccomp profile; per-job seccomp is a separate layer | Project §Containers; current Compose configuration |
| E4 | Uploaded files execute as code | No writable executable paths; tmpfs mounted `noexec`; files are never placed in a served directory | **5.3.1** |
| E5 | A malicious OpenAPI spec injects code during codegen | The spec is written by the project; oapi-codegen pinned to ≥ v2.8.2 | ADR 0011 |

**Coverage of ASVS V5 at L2:** 5.1.1 (documentation, in `docs/configuration.md` and `docs/security.md`), 5.2.1–5.2.3, 5.3.1–5.3.2, and 5.4.1–5.4.2 are covered. **5.4.3 (antivirus scanning) is a deliberate deviation** (ADR 0014). Reimg voluntarily adopts the L3 items 5.2.4, 5.2.5, 5.2.6, and 5.3.3 ([ASVS 5.0 V5](https://github.com/OWASP/ASVS/blob/master/5.0/en/0x14-V5-File-Handling.md)). Mapping documents that use ASVS 4.0.3 numbering (V12) do not apply ([ASVS 4.0.3 V12](https://raw.githubusercontent.com/OWASP/ASVS/v4.0.3/4.0/en/0x20-V12-Files-Resources.md)). The historical ASVS review must be re-evaluated for the current single-container boundary; see [asvs-review.md](asvs-review.md).

## Logging

The API and worker processes write JSON lines to standard output and nowhere else (ASVS 5.0 V16).

| Event | Level | Fields |
|---|---|---|
| Rejected API request (4xx) | info, event `request_rejected` | `route` (pattern, such as `POST /api/v1/jobs/{jobId}/files`), `method`, `status`, `code`, `duration_ms`, `job` (job ID, if any), `client` |
| Wrong or missing job token (401) | warn, event `auth_failed` | as above |
| Cross-origin state change (403) | warn, event `cross_origin_rejected` | as above |
| Rate limit (429) | warn, event `rate_limited` | as above |
| Server error (5xx) | error, event `server_error` | as above; the cause is logged in a separate entry without user data |
| Successful API request | debug only | as above |
| Start, shutdown, worker claims and failures | info to error | version, addresses, slot number |

`client` is the first 12 hex digits of an HMAC-SHA-256 of the client address, keyed with a secret that exists only in memory and changes on every start. It allows correlating the requests of one client within one run, but not identifying the client. File contents, original file names, job tokens, and IP addresses are never logged; `TestSecurityEventsLoggedAndCounted` checks this. The same events are counted on the optional metrics endpoint (`pixsheaf_security_events_total`).

