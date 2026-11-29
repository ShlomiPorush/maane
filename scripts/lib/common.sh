# shellcheck shell=bash

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export REPO_ROOT

TOOLCHAIN_IMAGE="maane-toolchain:local"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/maane"

die() {
  echo "error: $*" >&2
  exit 1
}

info() {
  echo "==> $*"
}

require_docker() {
  command -v docker >/dev/null 2>&1 || die "docker is not available. Run this inside WSL with Docker running."
  docker info >/dev/null 2>&1 || die "docker is installed but not reachable. Start Docker and try again."
}

build_toolchain() {
  require_docker
  docker build --quiet -f "$REPO_ROOT/docker/toolchain.Dockerfile" -t "$TOOLCHAIN_IMAGE" "$REPO_ROOT/docker" >/dev/null ||
    die "building the toolchain image failed"
}

in_toolchain() {
  mkdir -p "$CACHE_DIR/pnpm-store"
  local tty=()
  [ -t 1 ] && tty=(-t)
  docker run --rm "${tty[@]}" \
    --user "$(id -u):$(id -g)" \
    -v "$REPO_ROOT:/repo" \
    -v "$CACHE_DIR/pnpm-store:/pnpm-store" \
    -e npm_config_store_dir=/pnpm-store \
    -e CI="${CI:-}" \
    -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
    "${TOOLCHAIN_EXTRA_ARGS[@]}" \
    "$TOOLCHAIN_IMAGE" bash -c "$*"
}
TOOLCHAIN_EXTRA_ARGS=()

random_hex() {
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

install_deps() {
  in_toolchain "pnpm install --frozen-lockfile --reporter=append-only"
}

build_image() {
  local tag="$1" version="${2:-$1}"
  require_docker
  info "Building maane:$tag"
  docker build -f "$REPO_ROOT/docker/maane.Dockerfile" --build-arg "VERSION=$version" -t "maane:$tag" "$REPO_ROOT" ||
    die "building maane:$tag failed"
}

check_non_root() {
  local project="$1" service cid uids
  shift
  for service in "$@"; do
    cid="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service")"
    [ -n "$cid" ] || die "service $service is not running"
    uids="$(docker top "$cid" -o pid,uid | awk 'NR > 1 { print $2 }' | sort -u | tr '\n' ' ')"
    [ -n "$uids" ] || die "service $service has no process"
    if grep -qw 0 <<<"$uids"; then
      die "service $service runs a process as root (UIDs: $uids)"
    fi
    echo "    $service runs as UID ${uids% }"
  done
}

check_hardening() {
  local project="$1" service cid
  shift
  for service in "$@"; do
    cid="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service")"
    [ -n "$cid" ] || die "service $service is not running"
    [ "$(docker inspect -f '{{json .HostConfig.CapDrop}} {{json .HostConfig.CapAdd}}' "$cid")" = '["ALL"] null' ] ||
      die "$service holds capabilities"
    [ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$cid")" = true ] || die "$service has a writable root file system"
    docker inspect -f '{{range .HostConfig.SecurityOpt}}{{println .}}{{end}}' "$cid" | grep -qxE 'no-new-privileges(:true)?' ||
      die "$service may gain new privileges"
    echo "    $service holds no capabilities, read-only root, no new privileges"
  done
}

ROLLOUT_PRE_STOP_HOOK="touch /tmp/drain && sleep 45"
IMAGE_HEALTH_COMMAND=(node dist/server/healthcheck.js)
IMAGE_HEALTHCHECK='{"Test":["CMD","node","dist/server/healthcheck.js"],"Interval":10000000000,"Timeout":5000000000,"StartPeriod":90000000000,"Retries":3}'

check_rollout_image() {
  local image="$1"
  [ "$(docker image inspect -f '{{index .Config.Labels "docker-rollout.pre-stop-hook"}}' "$image")" = "$ROLLOUT_PRE_STOP_HOOK" ] ||
    die "$image does not carry docker-rollout.pre-stop-hook=\"$ROLLOUT_PRE_STOP_HOOK\""
  [ "$(docker image inspect -f '{{json .Config.Healthcheck}}' "$image")" = "$IMAGE_HEALTHCHECK" ] ||
    die "$image does not carry the health check $IMAGE_HEALTHCHECK, whose three failures at 10 s fit in the hook's 45 s"
  echo "    $image carries the docker rollout pre-stop hook and its health check"
}

image_health_passes() {
  docker exec "$1" "${IMAGE_HEALTH_COMMAND[@]}"
}

check_image_health() {
  local project="$1" server worker
  server="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=server")"
  worker="$(docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=worker")"
  [ -n "$server" ] || die "service server is not running"
  [ -n "$worker" ] || die "service worker is not running"
  image_health_passes "$server" || die "the image's health check fails in server"
  image_health_passes "$worker" || die "the image's health check fails in worker"
  docker exec "$server" touch /tmp/drain || die "could not start a drain in server"
  if image_health_passes "$server"; then
    docker exec "$server" rm -f /tmp/drain
    die "the image's health check passes in server while it drains"
  fi
  docker exec "$server" rm -f /tmp/drain || die "could not end the drain in server"
  image_health_passes "$server" || die "the image's health check fails in server after its drain ended"
  echo "    the image's health check passes in server and worker, and fails in server while it drains"
}

require_linux_dir() {
  local resolved
  resolved="$(realpath -m "$1")"
  case "$resolved" in
    /mnt/*) die "$resolved is on the Windows file system; set MAANE_DATA_DIR to a Linux path" ;;
  esac
}

require_outside_repo() {
  local resolved
  resolved="$(realpath -m "$1")"
  case "$resolved/" in
    "$REPO_ROOT"/*) die "$resolved is inside the repository; set MAANE_DATA_DIR to a path outside it" ;;
  esac
}

remove_data_dir() {
  local dir="$1"
  [ -d "$dir" ] || return 0
  build_toolchain
  docker run --rm --user 0 -v "$dir:/target" "$TOOLCHAIN_IMAGE" bash -c 'shopt -s dotglob; rm -rf /target/*' ||
    die "could not empty $dir"
  rmdir "$dir"
}

POSTGRES_ENV_NAMES=(POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD)
APP_ENV_NAMES=(DATABASE_URL MAANE_AUTH_SECRETS MAANE_SETTINGS_KEYS)

env_file_valid() {
  local file="$1" name
  shift
  if [ ! -f "$file" ] || [ -L "$file" ]; then return 1; fi
  [ "$(stat -c %a "$file")" = 600 ] || return 1
  for name in "$@"; do
    grep -qE "^$name=.+" "$file" || return 1
  done
}

ensure_stack_env() {
  local dir="$1" contents password tmp lock has_postgres=0 has_app=0
  require_linux_dir "$dir"
  require_outside_repo "$dir"
  mkdir -p "$dir/postgres"
  chmod 700 "$dir"
  exec {lock}>"$dir/.secrets.lock" || die "cannot open the lock in $dir"
  flock "$lock" || die "cannot lock $dir"
  if [ ! -e "$dir/postgres.env" ] && [ ! -e "$dir/app.env" ]; then
    contents="$(ls -A "$dir/postgres")" || die "cannot read $dir/postgres; no secrets were created"
    [ -z "$contents" ] || die "$dir/postgres holds a database, but its password and keys are missing.
  Restore postgres.env and app.env, or start over with: scripts/local.sh nuke"
    password="$(random_hex)"
    tmp="$(mktemp -d "$dir/.env.XXXXXX")"
    (
      umask 077
      printf 'POSTGRES_USER=maane\nPOSTGRES_DB=maane\nPOSTGRES_PASSWORD=%s\n' "$password" >"$tmp/postgres.env"
      printf 'DATABASE_URL=postgres://maane:%s@postgres:5432/maane\nMAANE_AUTH_SECRETS=1:%s\nMAANE_SETTINGS_KEYS=1:%s\n' \
        "$password" "$(random_hex)" "$(random_hex)" >"$tmp/app.env"
    )
    if ln "$tmp/postgres.env" "$dir/postgres.env" 2>/dev/null; then
      ln "$tmp/app.env" "$dir/app.env" 2>/dev/null || true
    fi
    rm -r -f -- "$tmp"
  fi
  [ -e "$dir/postgres.env" ] && has_postgres=1
  [ -e "$dir/app.env" ] && has_app=1
  if [ "$has_postgres" != "$has_app" ]; then
    contents="$(ls -A "$dir/postgres")" || die "cannot read $dir/postgres"
    [ -n "$contents" ] ||
      die "$dir holds only one of postgres.env and app.env, and no database yet: an earlier start stopped half way.
  Delete the file that is there, then start again"
    die "$dir holds a database but only one of postgres.env and app.env. Restore the missing file; new values would not open the database"
  fi
  env_file_valid "$dir/postgres.env" "${POSTGRES_ENV_NAMES[@]}" ||
    die "$dir/postgres.env is missing, incomplete, or not mode 600. Restore it; new values would not open the database"
  env_file_valid "$dir/app.env" "${APP_ENV_NAMES[@]}" ||
    die "$dir/app.env is missing, incomplete, or not mode 600. Restore it; new keys would not read the stored secrets"
  exec {lock}>&-
}

VAPID_ENV_NAMES=(MAANE_VAPID_PUBLIC_KEY MAANE_VAPID_PRIVATE_KEY)
VAPID_LINE='^[[:space:]]*(export[[:space:]]+)?MAANE_VAPID_(PUBLIC|PRIVATE)_KEY([^][A-Za-z0-9_.-]|$)'

vapid_generator() {
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --entrypoint node "$1" dist/worker/vapid-keys.js
}

ensure_vapid_keys() {
  local dir="$1" image="$2" file lock keys shape separator
  file="$dir/app.env"
  require_linux_dir "$dir"
  require_outside_repo "$dir"
  exec {lock}>"$dir/.secrets.lock" || die "cannot open the lock in $dir"
  flock "$lock" || die "cannot lock $dir"
  env_file_valid "$file" "${APP_ENV_NAMES[@]}" ||
    die "$file is missing, incomplete, or not mode 600. Restore it; new keys would not read the stored secrets"
  if env_file_valid "$file" "${VAPID_ENV_NAMES[@]}"; then
    exec {lock}>&-
    return 0
  fi
  if grep -qE "$VAPID_LINE" "$file"; then
    die "$file already sets a VAPID key, but not both as plain NAME=value lines. Fix it by hand; a new pair would disconnect every device's notifications"
  fi
  keys="$(vapid_generator "$image")" || die "the VAPID key generator in $image failed; $file is unchanged"
  shape=$'^MAANE_VAPID_PUBLIC_KEY=[A-Za-z0-9_-]{87}\nMAANE_VAPID_PRIVATE_KEY=[A-Za-z0-9_-]{43}$'
  [[ "$keys" =~ $shape ]] ||
    die "the VAPID key generator in $image printed something unexpected; $file is unchanged"
  separator=""
  if [ -n "$(tail -c 1 "$file")" ]; then separator=$'\n'; fi
  (
    umask 077
    printf '%s%s\n' "$separator" "$keys" >>"$file"
  ) || die "cannot append the VAPID keys to $file"
  env_file_valid "$file" "${APP_ENV_NAMES[@]}" "${VAPID_ENV_NAMES[@]}" ||
    die "$file is not complete or not mode 600 after adding the VAPID keys"
  exec {lock}>&-
  info "Added a VAPID key pair for browser notifications to $file"
}

FILES_OWNER="1000:1000"
CLAMAV_OWNER="100:101"
CLAMAV_CACHE="$CACHE_DIR/clamav"
CLAMAV_CACHE_LOCK="$CACHE_DIR/clamav.lock"

ensure_stack_dirs() {
  local dir="$1" lock
  require_linux_dir "$dir"
  require_outside_repo "$dir"
  build_toolchain
  mkdir -p "$CLAMAV_CACHE"
  exec {lock}>"$CLAMAV_CACHE_LOCK" || die "cannot open $CLAMAV_CACHE_LOCK"
  flock "$lock" || die "cannot lock $CLAMAV_CACHE_LOCK"
  # shellcheck disable=SC2016 # expands inside the container
  docker run --rm --user 0 -v "$dir:/stack" -v "$CLAMAV_CACHE:/cache:ro" "$TOOLCHAIN_IMAGE" bash -c '
    set -euo pipefail
    install -d -o "${0%:*}" -g "${0#*:}" -m 750 /stack/data
    install -d -o "${1%:*}" -g "${1#*:}" -m 755 /stack/clamav
    shopt -s nullglob
    # freshclam keeps a database as .cvd, or as .cld once a differential update changed it: either one is a cache.
    if [ ! -e /stack/clamav/main.cvd ] && [ ! -e /stack/clamav/main.cld ] &&
      { [ -e /cache/main.cvd ] || [ -e /cache/main.cld ]; }; then
      files=(/cache/*.cvd /cache/*.cld /cache/*.sign)
      cp -- "${files[@]}" /stack/clamav/
      chown -R "$1" /stack/clamav
      echo "    signatures copied from the cache"
    fi' "$FILES_OWNER" "$CLAMAV_OWNER" || die "cannot prepare the data and signature directories in $dir"
  exec {lock}>&-
}

save_clamav_cache() {
  local dir="$1" lock
  [ -e "$dir/clamav/main.cvd" ] || [ -e "$dir/clamav/main.cld" ] || return 0
  mkdir -p "$CLAMAV_CACHE"
  exec {lock}>"$CLAMAV_CACHE_LOCK" || die "cannot open $CLAMAV_CACHE_LOCK"
  flock "$lock" || die "cannot lock $CLAMAV_CACHE_LOCK"
  # shellcheck disable=SC2016 # expands inside the container
  docker run --rm --user 0 -v "$dir/clamav:/stack:ro" -v "$CACHE_DIR:/caches" "$TOOLCHAIN_IMAGE" bash -c '
    set -euo pipefail
    shopt -s nullglob
    rm -rf /caches/clamav.new /caches/clamav.old
    mkdir /caches/clamav.new
    files=(/stack/*.cvd /stack/*.cld /stack/*.sign)
    [ ${#files[@]} -eq 0 ] || cp -- "${files[@]}" /caches/clamav.new/
    chown -R "$0" /caches/clamav.new
    chmod 755 /caches/clamav.new
    mv /caches/clamav /caches/clamav.old
    mv /caches/clamav.new /caches/clamav
    rm -rf /caches/clamav.old' "$(id -u):$(id -g)" || echo "warning: could not save the ClamAV signatures to $CLAMAV_CACHE" >&2
  exec {lock}>&-
}

DEV_PROJECT="maane-dev"
DEV_COMPOSE_FILE="$REPO_ROOT/docker-compose-dev.yml"
DEV_DEFAULT_DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/maane-dev"

dev_compose() {
  [ -f "$DEV_COMPOSE_FILE" ] || die "docker-compose-dev.yml is missing. Create it with:
  cp docker/docker-compose-dev.example.yml docker-compose-dev.yml"
  local data_dir="${MAANE_DATA_DIR:-$DEV_DEFAULT_DATA_DIR}" port="${MAANE_PORT:-8095}"
  env -u COMPOSE_ENV_FILES MAANE_DATA_DIR="$data_dir" MAANE_IMAGE_TAG=dev MAANE_PORT="$port" \
    MAANE_PUBLIC_URL="${MAANE_PUBLIC_URL:-http://127.0.0.1:$port}" \
    docker compose --env-file /dev/null -p "$DEV_PROJECT" --project-directory "$REPO_ROOT" -f "$DEV_COMPOSE_FILE" "$@"
}
