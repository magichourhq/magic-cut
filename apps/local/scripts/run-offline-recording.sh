#!/usr/bin/env bash
set -euo pipefail

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repository_directory="$(cd -- "$script_directory/../../.." && pwd)"
package_directory="${1:?Usage: bash scripts/run-offline-recording.sh /absolute/extracted-package [results-directory]}"
results_directory="${2:-$repository_directory/examples/verification/offline-recording}"
exec bash "$script_directory/run-offline-test.sh" "$package_directory" "$results_directory" --recording
