#!/usr/bin/env bash
set -euo pipefail

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
app_directory="$(cd -- "$script_directory/.." && pwd)"
repository_directory="$(cd -- "$app_directory/../.." && pwd)"
package_directory="${1:?Usage: bash scripts/run-offline-test.sh /absolute/extracted-package [results-directory] [--smoke|--endurance|--endurance-smoke]}"
package_directory="$(realpath -- "$package_directory")"
results_directory="${2:-$repository_directory/examples/verification/offline-package}"
mkdir -p -- "$results_directory"
results_directory="$(realpath -- "$results_directory")"
test_mode="${3:-full}"
node_relative="${MAGIC_CUT_PACKAGE_NODE:-runtime/node}"
server_relative="${MAGIC_CUT_PACKAGE_SERVER:-scripts/serve.mjs}"
image_identity="${MAGIC_CUT_OFFLINE_IMAGE:-sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9}"
browser_directory="$(dirname -- "$(readlink -f /snap/chromium/current/usr/lib/chromium-browser/chrome)")"
container_name="magic-cut-offline-$$"
recording_mounts=()
replay_mounts=()
if [[ "$test_mode" == "--vfr-replay" ]]; then
  replay_directory="${MAGIC_CUT_VFR_REPLAY_DIRECTORY:?Set the exact preserved failed-case directory for --vfr-replay}"
  replay_directory="$(realpath -- "$replay_directory")"
  test -d "$replay_directory"
  [[ "$(basename -- "$replay_directory")" =~ ^case-[0-9]{6}-[0-9]+$ ]]
  test -f "$replay_directory/failure.magiccut"
  test -f "$replay_directory/plan.json"
  replay_mounts=(
    --mount "type=bind,source=$replay_directory,target=/replay-input,readonly"
    --env MAGIC_CUT_VFR_REPLAY_DIRECTORY=/replay-input
  )
fi
if [[ "$test_mode" == "--recording" ]]; then
  playwright_ffmpeg_directory="${MAGIC_CUT_PLAYWRIGHT_FFMPEG_DIRECTORY:-$HOME/.cache/ms-playwright/ffmpeg-1011}"
  test -x "$playwright_ffmpeg_directory/ffmpeg-linux"
  recording_mounts=(
    --mount "type=bind,source=$playwright_ffmpeg_directory,target=/playwright-assets/ffmpeg-1011,readonly"
    --env PLAYWRIGHT_BROWSERS_PATH=/playwright-assets
  )
fi

test -f "$package_directory/$node_relative"
test -f "$package_directory/$server_relative"
test -f "$app_directory/node_modules/playwright/package.json"
docker image inspect "$image_identity" >/dev/null

cleanup_container() {
  if docker container inspect "$container_name" >/dev/null 2>&1; then
    docker stop --time 5 "$container_name" >/dev/null
  fi
}
trap cleanup_container EXIT INT TERM

docker run --rm --pull never --name "$container_name" \
  --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" --cpus 2 --memory 3g \
  --tmpfs /tmp:rw,nosuid,nodev,size=1073741824,mode=1777 \
  --mount "type=bind,source=$package_directory,target=/package,readonly" \
  --mount "type=bind,source=$app_directory/scripts,target=/harness/scripts,readonly" \
  --mount "type=bind,source=$app_directory/node_modules,target=/harness/node_modules,readonly" \
  --mount "type=bind,source=$repository_directory/examples/owned-sources,target=/fixtures,readonly" \
  --mount "type=bind,source=$results_directory,target=/results" \
  --mount "type=bind,source=$browser_directory,target=/browser,readonly" \
  --mount type=bind,source=/usr/lib/aarch64-linux-gnu,target=/usr/lib/aarch64-linux-gnu,readonly \
  --mount type=bind,source=/usr/share/fonts,target=/usr/share/fonts,readonly \
  --mount type=bind,source=/etc/fonts,target=/etc/fonts,readonly \
  --mount type=bind,source=/etc/alternatives,target=/etc/alternatives,readonly \
  --mount type=bind,source=/bin/ip,target=/usr/local/bin/ip,readonly \
  --mount type=bind,source=/usr/bin/ffprobe,target=/usr/local/bin/ffprobe,readonly \
  --mount type=bind,source=/usr/bin/ffmpeg,target=/usr/local/bin/ffmpeg,readonly \
  "${recording_mounts[@]}" \
  "${replay_mounts[@]}" \
  --env MAGIC_CUT_PACKAGE_DIR=/package \
  --env "MAGIC_CUT_PACKAGE_NODE=$node_relative" \
  --env "MAGIC_CUT_PACKAGE_SERVER=$server_relative" \
  --env MAGIC_CUT_FIXTURES=/fixtures --env MAGIC_CUT_OUTPUT_DIR=/results \
  --env MAGIC_CUT_CHROMIUM=/browser/chrome \
  --env XDG_CONFIG_HOME=/tmp/magic-cut-config --env XDG_CACHE_HOME=/tmp/magic-cut-cache \
  --env "MAGIC_CUT_OFFLINE_IMAGE=$image_identity" \
  --env "MAGIC_CUT_ENDURANCE_DEADLINE=${MAGIC_CUT_ENDURANCE_DEADLINE:-2026-12-02T20:24:00Z}" \
  --env "MAGIC_CUT_ENDURANCE_MAX_CASES=${MAGIC_CUT_ENDURANCE_MAX_CASES:-600}" \
  --env "MAGIC_CUT_ENDURANCE_SEED=${MAGIC_CUT_ENDURANCE_SEED:-1296123721}" \
  --env "MAGIC_CUT_ENDURANCE_MIN_FREE_GIB=${MAGIC_CUT_ENDURANCE_MIN_FREE_GIB:-110}" \
  --entrypoint "/package/$node_relative" \
  "$image_identity" /harness/scripts/verify-offline-package.mjs "$test_mode"
