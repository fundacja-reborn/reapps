#!/bin/sh
# Xcode build phase of the iOS shells ("Check web bundle version", the first
# phase of the App target in apps/<app>/ios/App/App.xcodeproj).
#
# The native apps carry the web app inside the package: `cap sync ios` copies
# the native build into ios/App/App/public, and that folder is gitignored.
# Xcode archives whatever is there. An Archive without a fresh sync ships the
# previous frontend under the new version and build number, and nothing in
# Xcode shows it (re/notes 1.3.3 build 12 went to TestFlight with the 0.66.2
# frontend, 2026-12-13).
#
# The native build names the bundle after the app version (`kit.version.name`
# in svelte.config.js, read from apps/<app>/package.json), so the bundle in
# the project can be compared with the version the repository is at:
#   Release (Archive): a difference stops the build.
#   Debug (Run):       a difference is a warning.
#
# It compares versions, not commits: a bundle built from an older commit of
# the same version passes. The archive check in the release runbook stays.
#
# POSIX sh and sed only: the phase runs with Xcode's bare PATH (no node), and
# the spec that pins this script runs on Linux in CI.

set -eu

: "${SRCROOT:?SRCROOT is not set: this script runs as an Xcode build phase}"

bundle_file="$SRCROOT/App/public/_app/version.json"
manifest_file="$SRCROOT/../../package.json"
app_name=$(basename "$(cd "$SRCROOT/../.." && pwd)")
sync_command="node scripts/build-native-aab.mjs --app=$app_name --keep-version --ios"

if [ "${CONFIGURATION:-}" = "Release" ]; then
	level="error"
else
	level="warning"
fi

# Xcode lists lines that start with "error: " / "warning: " as build issues.
report() {
	echo "$level: $1" >&2
	if [ "$level" = "error" ]; then
		exit 1
	fi
	exit 0
}

# The first "version": "..." of a JSON file. In a package.json that is the
# top-level one, in version.json it is the only key.
read_version() {
	sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -n 1
}

if [ ! -f "$manifest_file" ]; then
	report "no package.json at $manifest_file: cannot tell which version the web bundle should be"
fi
expected=$(read_version "$manifest_file")
if [ -z "$expected" ]; then
	report "no version in $manifest_file"
fi

if [ ! -f "$bundle_file" ]; then
	report "no web bundle in ios/App/App/public (expected $expected). From the repository root run: $sync_command"
fi
actual=$(read_version "$bundle_file")
if [ -z "$actual" ]; then
	report "no version in $bundle_file (expected $expected). From the repository root run: $sync_command"
fi

if [ "$actual" != "$expected" ]; then
	report "the web bundle in ios/App/App/public is $actual, apps/$app_name/package.json is $expected: this build would ship the old frontend. From the repository root run: $sync_command"
fi

echo "web bundle $actual matches apps/$app_name/package.json"
