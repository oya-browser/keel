#!/bin/sh
# Builds the iPhone app for the App Store and uploads it to App Store Connect, in one command
# (`make ios-release`). A change to the phone page does not need this: `pnpm run deploy:prod` in
# relay/ publishes it signed and the app takes it at its next launch (`mobile/src-tauri/src/page.rs`).
# This is for a change to the native side, which is when `NATIVE` there goes up.
#
# The version is the workspace's (Cargo.toml), so the phone app and the desktop it pairs with
# say the same number. The build number counts up within a version and starts again at 1 when
# the version moves; App Store Connect refuses a build number it has seen.
#
# Signing is Xcode's automatic signing on this Mac (team 68267DX5UC). The upload needs an App
# Store Connect API key: ASC_KEY_ID and ASC_ISSUER_ID in the environment, and the key itself at
# ~/.appstoreconnect/private_keys/AuthKey_<ASC_KEY_ID>.p8, where altool looks for it.
set -eu
cd "$(dirname "$0")/.."
sh packaging/ios-sdk.sh

: "${ASC_KEY_ID:?Set ASC_KEY_ID to the ID of the App Store Connect API key}"
: "${ASC_ISSUER_ID:?Set ASC_ISSUER_ID to the App Store Connect issuer ID}"
key="$HOME/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8"
[ -f "$key" ] || { echo "No API key at $key"; exit 1; }

conf=mobile/src-tauri/tauri.conf.json
plist=mobile/src-tauri/gen/apple/oya-factory-mobile_iOS/Info.plist
version="$(sed -n 's/^version *= *"\(.*\)"/\1/p' Cargo.toml | head -1)"
was="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$conf")"
last="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$plist")"
# `0.4.122.2` is build 2 of 0.4.122; a bare version is build 1.
if [ "$was" = "$version" ]; then
  case "$last" in "$version".*) build=$(( ${last##*.} + 1 )) ;; *) build=2 ;; esac
else
  build=1
fi
sed -i '' "s/^  \"version\": \"$was\",$/  \"version\": \"$version\",/" "$conf"

echo "    building the iPhone app $version ($build)"
(cd mobile && LANG=en_US.UTF-8 pnpm tauri ios build --export-method app-store-connect --build-number "$build")

ipa="mobile/src-tauri/gen/apple/build/arm64/Oya Factory.ipa"
echo "    uploading to App Store Connect"
xcrun altool --upload-app --type ios -f "$ipa" --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"

git commit -qm "chore(mobile): $version ($build)" -- "$conf" "$plist"
git push -q origin HEAD
echo "    uploaded $version ($build). In App Store Connect, add it to a version and submit it for review."
