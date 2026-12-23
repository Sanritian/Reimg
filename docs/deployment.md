# Deployment

Reimg's default `compose.yaml` starts one `pixsheaf` service from the single image `ghcr.io/benerages/reimg`. The API and worker run as two processes in that container and communicate through a private Unix socket at `/run/pixsheaf/private/api.sock`.

| Service | Image | Processes and network | Writable |
|---|---|---|---|
| `pixsheaf` | `ghcr.io/benerages/reimg` | API and worker; shared container network namespace, HTTP published on `127.0.0.1:8080`; private Unix socket for job transport | `/tmp` (512 MiB tmpfs, `noexec,nosuid,nodev`) and `/run/pixsheaf` (1 MiB tmpfs for the private socket directory) |

The container runs as UID/GID 10001 with a read-only root filesystem, no Linux capabilities, `no-new-privileges`, and memory and process limits. Each file is still processed in a separate job process with seccomp, Landlock, and rlimits. The API and worker supervisor processes share the container's network namespace: unlike the legacy split worker, the worker supervisor is **not** isolated with `network_mode: none`. The per-job seccomp policy still denies socket and connect syscalls. See [security.md](security.md) for this remaining boundary.

Do not scale the default service to add workers. Increase `PIXSHEAF_MAX_CONCURRENCY` within the container's memory and CPU budget instead. There is no default `worker` service to scale.

The older dual-container layout is retained only for compatibility in `compose.upstream.yaml` and related `*.upstream.*` files. It is not the default Reimg deployment and its old `pixsheaf-api`/`pixsheaf-worker` images are not part of the single-image release matrix. Use it only explicitly, for example:

```sh
docker compose -f compose.upstream.yaml up -d
```

That legacy file has separate `api` and `worker` services and gives the old worker `network_mode: none`; those settings do not describe `compose.yaml`. The compatibility layout was not built or verified during this documentation update.

## Installing and updating a release

The release workflow is configured to attach a generated `compose.yaml` to each release it publishes. The generated file omits the development build section and pins the single Reimg image by tag and digest. This does not establish that a release or asset has already been published or verified.

For an **already published release that provides this asset**, replace `<version>` with its version:

```sh
mkdir reimg && cd reimg
curl -fsSLO https://github.com/benerages/pixsheaf/releases/download/v<version>/compose.yaml
docker compose up -d
```

Settings go into an optional `.env` file next to it ([configuration.md](configuration.md)). To update, replace `compose.yaml` with the one from the new release and run `docker compose up -d` again; jobs in progress are lost on restart. Because the generated image reference is pinned by digest, a moved tag in the registry does not change what that file runs. For a published image, use the `cosign verify` and attestation-verification commands generated in that release's notes.

The `compose.yaml` in the repository is for development: it builds the single image from the root `Dockerfile` with `docker compose up -d --build`.

## Publishing behind a reverse proxy

The default port mapping publishes the API only on the host's loopback interface (the container process itself listens on `:8080`). Put a TLS-terminating reverse proxy in front of it and set `PIXSHEAF_TRUSTED_PROXIES` to the proxy's address so client IPs are used for rate limiting.

The proxy is responsible for (see [asvs-review.md](asvs-review.md), "Operator responsibilities"):

- TLS 1.2 and 1.3 only, with a publicly trusted certificate;
- `Strict-Transport-Security: max-age=63072000; includeSubDomains`;
- redirecting plain HTTP to HTTPS for browsers;
- a hostname of its own for Reimg, not a path on a site shared with other applications;
- not caching `/api/` responses (the API sends `Cache-Control: no-store`) and not buffering the event stream `/api/v1/jobs/{id}/events`;
- request bodies at least as large as `PIXSHEAF_MAX_UPLOAD_MB` and `PIXSHEAF_MAX_ARCHIVE_MB`.

Caddy does most of this by default:

```caddyfile
reimg.example.org {
	header Strict-Transport-Security "max-age=63072000; includeSubDomains"
	reverse_proxy 127.0.0.1:8080
}
```

With nginx:

```nginx
server {
    listen 443 ssl;
    server_name reimg.example.org;
    ssl_protocols TLSv1.2 TLSv1.3;
    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;
    client_max_body_size 110m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

Serve Reimg over HTTPS. The job cookie is always `Secure`; browsers send it over plain HTTP only to `localhost` and `127.0.0.1`. Over plain HTTP on another address, event streams and download links that rely on the cookie do not work.

Per-client limits (open jobs, requests per minute) and the fair queue tell clients apart by IP address (ADR 0022). The API sees the address of the connection's peer. With the default port mapping (`127.0.0.1:8080:8080`), a proxy on the host reaches the API through Docker's bridge, so the peer is the bridge gateway (for example `172.18.0.1`), not `127.0.0.1`. Add the network the proxy connects from to `PIXSHEAF_TRUSTED_PROXIES` (for example the `pixsheaf_default` subnet shown by `docker network inspect pixsheaf_default`). Without it, all clients behind the proxy share one identity and one set of limits. `X-Forwarded-For` is read only from trusted peers, and only its rightmost untrusted entry counts, so clients cannot choose their identity.

Uploads are anonymous by default (ADR 0015). To restrict access, use forward authentication or basic authentication in the proxy; Reimg itself needs no change.

## Logs and metrics

The API and worker write JSON lines to standard output; collect them with Docker's log driver. What is logged, and what never is, is described in [security.md](security.md#logging).

Prometheus metrics are off by default. To enable them, set `PIXSHEAF_METRICS_ADDR=:9464` in the `pixsheaf` service environment and let Prometheus reach that container on an internal Docker network. Only the API creates the metrics listener; the worker reads the same environment but does not open this address. Do not add a `ports:` entry for it.

## Optional: gVisor

To run the whole single container under gVisor, install `runsc`, register it as a Docker runtime, and start with:

```sh
docker compose -f compose.yaml -f deploy/compose.gvisor.yaml up -d
```

The override targets `pixsheaf`, not the legacy `api`/`worker` services. The worker checks its job sandbox at startup and refuses to start without the required seccomp protections or, by default, Landlock. If it stops with "Landlock is unavailable" under gVisor, set `PIXSHEAF_REQUIRE_LANDLOCK=false`; gVisor is then an additional container boundary, but this does not restore network-namespace separation between the API and worker supervisor.

To see what the host offers, look at the worker's start message: `landlock_abi` is the Landlock version its job processes use.

## Hosts with `userns-remap`

Reimg runs as the non-root UID/GID 10001 configured in the image and Compose file. The default socket directory is created by the entrypoint on a tmpfs with mode 0700; the legacy dual-container socket volume instead takes its ownership from the old images (ADR 0007, amendment). Test any `userns-remap` deployment rather than assuming the legacy volume ownership rules apply unchanged to the single container.

## Verifying the isolation

`tests/container/run.sh` builds and starts the default single image and runs `pixsheaf-worker selfcheck` inside the `pixsheaf` container. It checks container hardening, the private socket directory, codec probes, and the per-job sandbox. It explicitly does **not** require the legacy assertions that the worker supervisor has only loopback, cannot resolve names or connect out, or has a read-only socket directory; those do not apply to the shared-network-namespace deployment.

For the old compatibility layout only, `tests/container/run.sh upstream` runs the legacy dual-container checks, including the old worker's no-network and read-only-socket assertions. A successful legacy check is not evidence that the default single container has the same network isolation. The default single-container mode passed on 2026-12-22: all seven codec checks and every applicable hardening, seccomp, Landlock, and rlimits check succeeded; four legacy network/socket assertions were reported as not applicable. The legacy dual-container and gVisor modes were not run in this verification pass.
