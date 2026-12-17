#!/bin/sh
# Stop a release before signing if the selected device SDK predates Apple's April 2027 minimum.
set -eu
minimum=27
xcodebuild -version
sdk="$(xcrun --sdk iphoneos --show-sdk-version)"
echo "iPhoneOS SDK $sdk"
major=${sdk%%.*}
case "$major" in
  ''|*[!0-9]*) echo "Cannot identify the iOS SDK." >&2; exit 1 ;;
esac
if [ "$major" -lt "$minimum" ]; then
  echo "Select Xcode $minimum or newer with the iOS $minimum SDK before uploading." >&2
  exit 1
fi
