# Configuration

Reimg is configured only through environment variables. Every setting has a secure default; you only need to set what you want to change. The existing variable names retain the `PIXSHEAF_*` prefix. In the default `compose.yaml`, the single `pixsheaf` service reads an optional `.env` file in the same folder as `compose.yaml` (see [`.env.example`](../.env.example)). Size variables named `*_MB` are interpreted as MiB (2^20 bytes).

Unknown `PIXSHEAF_*` variables are rejected at startup, so a typo cannot silently fall back to a default. Invalid values are rejected with an error that names the variable.

| Variable | Default | Allowed values | Description |
|---|---|---|---|
| `PIXSHEAF_LISTEN_ADDR` | `127.0.0.1:8080` (binary), `:8080` (image) | `host:port` | Public HTTP address of the API. In the container it listens on all container interfaces; `compose.yaml` publishes it on `127.0.0.1` only. |
| `PIXSHEAF_SOCKET` | `/run/pixsheaf/api.sock` (binary), `/run/pixsheaf/private/api.sock` (default image entrypoint) | absolute path | Private Unix socket between the API and worker in the same container. The entrypoint sets the latter and creates its parent with mode 0700. Change it only together with the entrypoint and tmpfs/socket-directory setup. The legacy dual-container setup uses a shared socket volume instead. |
| `PIXSHEAF_MAX_UPLOAD_MB` | `25` | 1–1024 | Maximum size of one uploaded file. |
| `PIXSHEAF_MAX_FILES` | `50` | 1–10000 | Maximum number of files per job. |
| `PIXSHEAF_JOB_TIMEOUT` | `60s` | Go duration, 1s–30m | Maximum processing time per file. |
| `PIXSHEAF_MAX_CONCURRENCY` | `2` | 1–256 | Files processed in parallel across all clients by the worker in the default single container. Size the container's `mem_limit` for this many job processes at `PIXSHEAF_JOB_MEMORY_MB` each, plus API, worker, and buffer overhead. The default Compose file has no separate worker service; replica scaling is not the supported way to add workers. With the defaults, two 1024 MiB per-job limits already total 2 GiB before overhead, equal to the container's 2 GiB `mem_limit`; concurrent memory-heavy jobs can therefore be OOM-killed even though each job is below its own limit. Lower either setting or raise the container limit. |
| `PIXSHEAF_JOB_MEMORY_MB` | `1024` | 64–65536 | `RLIMIT_DATA` limit of one job process (ADR 0006), including raster decoding and in-process VTracer conversion. This is not a total-RSS limit; the container's `mem_limit` remains the backstop. Keep the total job budget plus overhead below that container limit. For classifying certain encoding failures after encoding has failed, the code uses a rough estimate of 112 MiB plus 3 bytes per input pixel plus an encoder-specific allowance per output pixel (the table includes 96 bytes for SVG, 7 for ICO, 26 for lossless WebP, 20 for JPEG XL, and 12 for AVIF). Native VTracer errors bypass this raster heuristic. The estimate is not a guaranteed peak-memory bound or a preflight rejection threshold. A file that exhausts its limit can fail with `memory_limit_exceeded`. |
| `PIXSHEAF_MAX_JOB_MB` | `250` | 1–65536 | Maximum size of all uploads of one job together. |
| `PIXSHEAF_MAX_OUTPUT_MB` | `100` | 1–256 | Maximum size of one processed file. For SVG it can lower, but not raise, the separate 16 MiB native serialization cap below. |
| `PIXSHEAF_MAX_INPUT_PIXELS` | `50000000` | 1–1000000000 | Maximum width × height × frames of an upload, checked from the header before decoding. |
| `PIXSHEAF_MAX_OUTPUT_PIXELS` | `50000000` | 1–1000000000 | Maximum width × height of any intermediate or final image. SVG has the additional hard 4 MP cap below. |
| `PIXSHEAF_MAX_FRAMES` | `300` | 1–1000 | Maximum frames of an animated GIF or WebP. SVG uses the processed first frame only. |
| `PIXSHEAF_MAX_WATERMARK_KB` | `512` | 0–1024 | Maximum size of an image watermark; `0` disables image watermarks. |
| `PIXSHEAF_MAX_QUEUE` | `200` | 1–100000 | Files waiting for the worker. Further uploads get `503` with `Retry-After`. One client may fill at most `PIXSHEAF_MAX_FILES` of them (one full batch, counting its uploads in progress), so keep this a few times `PIXSHEAF_MAX_FILES`; images unpacked from a ZIP archive are always queued. |
| `PIXSHEAF_MAX_JOBS` | `200` | 1–100000 | Jobs kept in memory at the same time. |
| `PIXSHEAF_JOB_TTL` | `15m` | Go duration, 1m–24h | Lifetime of a job that is not downloaded; then it and its files are deleted. |
| `PIXSHEAF_TMP_DIR` | `/tmp/pixsheaf` | absolute path | Directory for uploads and results. Must be on a tmpfs; the API empties it on start and on shutdown. Files have random names and mode 0600 inside a mode-0700 directory. |
| `PIXSHEAF_MAX_STORE_MB` | `384` | 1–1048576 | All uploads and results together. Keep it below the size of the container's `/tmp` tmpfs (512 MiB in the default `compose.yaml`); when it is reached, uploads get `503`. Uploads count with the bytes received so far, so slow uploads hold no more than they sent. |
| `PIXSHEAF_MAX_JOBS_PER_CLIENT` | `10` | 1–100000 | Jobs one client may have open at the same time; beyond that `POST /jobs` answers `429`. Clients are told apart by IP address (ADR 0022). Independently, one client may send at most three uploads at the same time (the web UI sends three); a fourth gets `503` with `Retry-After`. |
| `PIXSHEAF_REQUESTS_PER_MINUTE` | `300` | 10–100000 | API requests per client and minute, with a burst of the same size; beyond that `429` with `Retry-After`. Health check and UI files are not counted. |
| `PIXSHEAF_MAX_ARCHIVE_MB` | `100` | 1–32768, at most half of `PIXSHEAF_JOB_MEMORY_MB` | Size of one uploaded ZIP archive. The archive is unpacked in a job process that holds it in memory. |
| `PIXSHEAF_MAX_ARCHIVE_ENTRIES` | `1000` | 1–100000 | Entries (files and folders) in one ZIP archive. |
| `PIXSHEAF_DISABLE_FORMATS` | empty | comma-separated input formats | Input formats to refuse in both API and job process. HEIC/HEIF is named `heif` (alias `heic`); disabling it does not disable AVIF, which shares the HEIF container. HEIC/HEIF is input only in every configuration; there is no HEIC output or x265 encoder. |
| `PIXSHEAF_TRUSTED_PROXIES` | empty | comma-separated CIDR prefixes | Reverse proxies whose `X-Forwarded-For` header is trusted. Empty: the header is ignored. |
| `PIXSHEAF_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` | Minimum log level. Rejected API requests are logged at `info`, security events (wrong token, cross-origin request, rate limit) at `warn`, successful requests only at `debug`. Logs never contain file contents, original file names, tokens, or plaintext IP addresses; clients appear as a short pseudonymous key that changes on every restart. |
| `PIXSHEAF_REQUIRE_LANDLOCK` | `true` | `true`, `false` | Worker setting. At startup the worker runs one job process and checks its sandbox (ADR 0006); it refuses to start if seccomp is not effective or, with `true`, if the kernel offers no Landlock. Set `false` only where Landlock is unavailable and another boundary such as gVisor isolates the container; the worker then logs a warning. It also warns when Landlock is older than ABI 6 (Linux 6.12): job processes then cannot be kept from signalling other jobs of the same worker. This setting does not change the shared API/worker network namespace. |
| `PIXSHEAF_METRICS_ADDR` | empty (off) | empty or `host:port` | Address of the Prometheus endpoint `GET /metrics` (job, queue, and storage gauges; processed and failed files; responses by status class; security events). Only the API opens this listener; the worker parses but does not use the setting. It carries no personal data, but keep it off the internet: publish it only on an internal network, for example `:9464` inside the container without a `ports:` entry. |

## SVG and ICO output limits

SVG is output only; SVG uploads are rejected. The official VTracer 1.0.0 staticlib is called through CGO in the same per-job sandbox as image decoding—there is no VTracer CLI, helper process, or external conversion service. The `color`, `mono`, and `pixel` modes process the already-processed first frame as 8-bit sRGB. Color and pixel modes preserve alpha when present; mono is flattened onto white. SVG always uses sRGB and never copies EXIF, XMP, GPS, or other source metadata, regardless of the metadata-keeping option.

The native boundary enforces all of these hard limits:

- at most **4,000,000 pixels** in the processed first frame;
- at most **16 MiB (16,777,216 bytes)** of serialized SVG, optionally lowered by `PIXSHEAF_MAX_OUTPUT_MB`;
- at most **100,000 shapes** and **2,000,000 path commands**;
- for the alpha-preserving mosaic path, at most **100,000 alpha regions** and **64 MiB (67,108,864 bytes)** of summed region-mask storage.

Final shape, command, and byte checks apply to every mode. The alpha mosaic path also has an early complexity preflight; the non-alpha upstream VTracer pipeline does not have an equivalent early preflight, so the job resource limits remain necessary. The existing `PIXSHEAF_JOB_TIMEOUT` and `PIXSHEAF_JOB_MEMORY_MB` also apply. The alpha-region and mask limits bound temporary native allocations; they are not additional environment variables.

ICO is output only. The available largest-icon choices are automatic, 16, 32, 48, 64, 128, and 256 pixels. Automatic mode includes only standard sizes up to the processed source's longest edge and never enlarges it; a source below 16 pixels produces one entry at its actual longest edge. An explicit numeric choice in the web UI inserts a `resize` step to that longest edge with `enlarge: true`, so it can enlarge the processed image; ICO encoding then retains every smaller standard size. API clients can request the same behavior with an explicit `resize` step and `enlarge: true`; selecting ICO output alone does not enlarge.

## Compose files

The development `compose.yaml` in the repository additionally reads `IMAGE_TAG` (default `latest`), `BIND_ADDRESS` (default `127.0.0.1`), and `PORT` (default `8080`); these are Compose substitutions, deliberately not `PIXSHEAF_*` variables. The release workflow is configured to generate a `compose.yaml` that omits the build section and pins that one image by digest; this does not assert that a release asset has already been published or verified.

`compose.upstream.yaml` and related `*.upstream.*` files are legacy dual-container compatibility configuration only. Their separate `api` and `worker` services, old images, shared socket volume, and worker `network_mode: none` do not apply to the default single-container deployment.
