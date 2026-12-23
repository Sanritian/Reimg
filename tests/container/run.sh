#!/usr/bin/env bash
# Default: build and start the single Reimg container, then inspect its
# hardening and private API/worker socket directory. Worker startup also runs
# the per-job sandbox verification; functional E2E tests are separate.
#   bash tests/container/run.sh          single container (runc)
#   bash tests/container/run.sh gvisor   single container under runsc
# Legacy split-container compatibility only:
#   bash tests/container/run.sh upstream
# The latter runs the old worker selfcheck, including its no-network and
# read-only-socket assertions; those assertions do not apply to Reimg's
# single container, where API and worker share the network namespace.
set -Eeuo pipefail
trap 'echo "FAIL: line $LINENO: $BASH_COMMAND" >&2' ERR
cd "$(dirname "$0")/../.."

mode=${1:-single}
runtime=""
case "$mode" in
  single)
    [[ $# -eq 0 || $# -eq 1 || ( $# -eq 2 && ${2:-} == gvisor ) ]] || {
      echo "usage: $0 [single [gvisor]|gvisor|upstream]" >&2
      exit 2
    }
    runtime=${2:-}
    ;;
  gvisor)
    [[ $# -eq 1 ]] || { echo "usage: $0 [single [gvisor]|gvisor|upstream]" >&2; exit 2; }
    mode=single
    runtime=gvisor
    ;;
  upstream)
    [[ $# -eq 1 ]] || { echo "usage: $0 [single [gvisor]|gvisor|upstream]" >&2; exit 2; }
    ;;
  *)
    echo "usage: $0 [single [gvisor]|gvisor|upstream]" >&2
    exit 2
    ;;
esac

if [[ $mode == upstream ]]; then
  [[ -z $runtime ]] || {
    echo "the gVisor overlay targets only the default single container" >&2
    exit 2
  }
  files=(-f compose.upstream.yaml -f tests/container/compose.upstream.test.yaml)
  service=worker
  inspect_services=(api worker)
else
  files=(-f compose.yaml -f tests/container/compose.test.yaml)
  service=pixsheaf
  inspect_services=(pixsheaf)
  if [[ $runtime == gvisor ]]; then
    files+=(-f deploy/compose.gvisor.yaml)
  fi
fi

# Fail before starting anything if an overlay adds an unknown service or is
# otherwise incompatible; never silently test an empty or partial stack.
docker compose "${files[@]}" config --quiet
services=$(docker compose "${files[@]}" config --services)
if [[ $mode == single && $services != pixsheaf ]]; then
  echo "single-container overlays must select only pixsheaf, got: $services" >&2
  exit 1
fi
if [[ $mode == upstream && $services != $'api\nworker' ]]; then
  echo "upstream overlays must select api and worker, got: $services" >&2
  exit 1
fi

cleanup() { docker compose "${files[@]}" down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT

status=0
if [[ $mode == upstream ]]; then
  docker compose "${files[@]}" up --build --abort-on-container-exit --exit-code-from "$service" || status=$?
else
  docker compose "${files[@]}" up --detach --build --wait || status=$?
fi

for inspected in "${inspect_services[@]}"; do
  container=$(docker compose "${files[@]}" ps -a -q "$inspected" | head -n1)
  if [[ -z $container ]]; then
    echo "$inspected container was not created" >&2
    status=1
    continue
  fi
  docker inspect --format "$inspected: User={{.Config.User}} ReadonlyRootfs={{.HostConfig.ReadonlyRootfs}} CapDrop={{.HostConfig.CapDrop}} SecurityOpt={{.HostConfig.SecurityOpt}}" "$container"
  [[ $(docker inspect --format '{{.Config.User}}' "$container") == 10001:10001 ]] || {
    echo "$inspected container is not running as UID/GID 10001" >&2
    status=1
  }
  [[ $(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$container") == true ]] || {
    echo "$inspected root filesystem is not read-only" >&2
    status=1
  }
  [[ $(docker inspect --format '{{json .HostConfig.CapDrop}}' "$container") == '["ALL"]' ]] || {
    echo "$inspected capabilities were not all dropped" >&2
    status=1
  }
  docker inspect --format '{{json .HostConfig.SecurityOpt}}' "$container" | grep -q 'no-new-privileges:true' || {
    echo "$inspected no-new-privileges is missing" >&2
    status=1
  }
  tmpfs_paths=(/tmp)
  if [[ $mode == single ]]; then
    tmpfs_paths+=(/run/pixsheaf)
    [[ $(docker inspect --format '{{.HostConfig.PidsLimit}}' "$container") == 256 ]] || {
      echo "$inspected pids limit is not 256" >&2
      status=1
    }
    [[ $(docker inspect --format '{{.HostConfig.Memory}}' "$container") == 2684354560 ]] || {
      echo "$inspected memory limit is not 2560 MiB" >&2
      status=1
    }
  fi
  for path in "${tmpfs_paths[@]}"; do
    tmpfs=$(docker inspect --format "{{index .HostConfig.Tmpfs \"$path\"}}" "$container")
    [[ $tmpfs == *noexec* && $tmpfs == *nosuid* && $tmpfs == *nodev* ]] || {
      echo "$inspected $path is not a noexec,nosuid,nodev tmpfs: $tmpfs" >&2
      status=1
    }
  done
done

if [[ $mode == single && $status -eq 0 ]]; then
  # Both processes use the entrypoint's private socket directory. Check its
  # permissions without weakening the read-only rootfs or tmpfs settings.
  socket_mode=$(docker compose "${files[@]}" exec -T "$service" \
    stat -c %a /run/pixsheaf/private) || status=$?
  [[ ${socket_mode:-} == 700 ]] || {
    echo "single-container socket directory is not mode 0700" >&2
    status=1
  }

  # Reuse the worker's codec and per-job sandbox checks. Only the split-worker
  # network/read-only-socket assertions are not applicable to this shared
  # network namespace and writable private socket directory. Every other
  # failure, an incomplete report, or a missing required PASS fails the test.
  # No codec or sandbox failure is exempted: all advertised formats must work.
  selfcheck_output=$(docker compose "${files[@]}" exec -T "$service" \
    /usr/local/bin/pixsheaf-worker selfcheck 2>&1) || true
  printf '%s\n' "$selfcheck_output"
  grep -qE '^selfcheck: [0-9]+ of [0-9]+ checks passed$' <<<"$selfcheck_output" || {
    echo "single-container selfcheck did not complete" >&2
    status=1
  }
  while IFS= read -r line; do
    [[ $line == FAIL* ]] || continue
    case "$line" in
      "FAIL  socket dir read-only"*|"FAIL  only loopback interface"*|\
      "FAIL  dns blocked"*|"FAIL  egress blocked "*)
        printf 'INFO (not applicable to single container): %s\n' "$line"
        ;;
      *)
        echo "unexpected single-container selfcheck failure: $line" >&2
        status=1
        ;;
    esac
  done <<<"$selfcheck_output"
  codec_count=$(grep -c '^PASS  codec ' <<<"$selfcheck_output" || true)
  [[ $codec_count -eq 7 ]] || {
    echo "single-container selfcheck passed $codec_count of 7 codec checks" >&2
    status=1
  }
  for check in \
    "api socket reachable" \
    "uid >= 10000" \
    "no capabilities" \
    "no_new_privs" \
    "seccomp active" \
    "root filesystem read-only" \
    "tmp writable and noexec" \
    "job: socket denied (seccomp)" \
    "job: exec denied (seccomp)" \
    "job: pidfd denied (seccomp)" \
    "job: landlock available" \
    "job: file creation denied" \
    "job: reads outside allowlist denied" \
    "job: no core dumps, no file writes" \
    "job: memory and CPU limits" \
    "job: inspect image in sandbox"; do
    grep -qF "PASS  $check" <<<"$selfcheck_output" || {
      echo "required single-container selfcheck did not pass: $check" >&2
      status=1
    }
  done
fi
exit "$status"
