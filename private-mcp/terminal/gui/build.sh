#!/bin/bash
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
output="$(dirname "$root")/Schachassistent.app"
if [[ $# -gt 0 ]]; then output="$1"; fi
cache="$(mktemp -d)"
trap 'rm -rf "$cache"' EXIT
mkdir -p "$output/Contents/MacOS" "$output/Contents/Resources/gui"
swiftc -parse-as-library -O -target "$(uname -m)-apple-macos14.0" \
  -module-cache-path "$cache" \
  "$here/Session.swift" "$here/Schachassistent.swift" "$here/Vorschau.swift" \
  -o "$output/Contents/MacOS/Schachassistent"
resources="$output/Contents/Resources"
cp "$root"/*.mjs "$root/uebersetzung.py" "$root/Schach.command" "$resources/"
chmod +x "$resources/Schach.command"
tools="$resources/tools"
mkdir -p "$tools/ChessRoller-MCP" "$tools/ToolIndex" "$tools/schach-workflow"
sourceTools="$HOME/Library/Application Support/oMLX"
cp "$sourceTools/ChessRoller-MCP/"{managed-stdio,descriptions,normalize-arguments}.mjs "$tools/ChessRoller-MCP/"
cp "$sourceTools/ToolIndex/chess-tool-index.json" "$tools/ToolIndex/"
cp "$HOME/schach-workflow/"{schach_workflow.py,schach-glossar.md} "$tools/schach-workflow/"
cp "$here/bridge.mjs" "$output/Contents/Resources/gui/"
cat > "$output/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Schachassistent</string>
<key>CFBundleIdentifier</key><string>local.schach.assistent</string>
<key>CFBundleName</key><string>Schachassistent</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$output"
codesign --verify --strict "$output"

