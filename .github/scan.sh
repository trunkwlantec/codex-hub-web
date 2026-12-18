#!/usr/bin/env bash
set -euo pipefail
version=8.30.1
expected=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
curl -fsSL --retry 3 "https://github.com/gitleaks/gitleaks/releases/download/v$version/gitleaks_${version}_linux_x64.tar.gz" -o "$dir/scanner.tgz"
echo "$expected  $dir/scanner.tgz" | sha256sum --check
tar -xzf "$dir/scanner.tgz" -C "$dir" gitleaks
"$dir/gitleaks" "$@" --redact --no-banner --max-archive-depth=2
