#!/usr/bin/env bash
set -euo pipefail

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repository_directory="$(cd -- "$script_directory/../../.." && pwd)"
package_directory="${1:?Usage: bash scripts/run-offline-endurance.sh /absolute/extracted-package [results-directory] [--smoke]}"
results_directory="${2:-$repository_directory/examples/verification/offline-endurance}"
mode="--endurance"
if [[ "${3:-}" == "--smoke" ]]; then
  mode="--endurance-smoke"
fi
exec bash "$script_directory/run-offline-test.sh" "$package_directory" "$results_directory" "$mode"
