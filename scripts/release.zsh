#!/bin/zsh
set -euo pipefail
cd "${0:A:h:h}"
source scripts/dev-env.zsh
version=$(node -p "require('./src-tauri/tauri.conf.json').version")
out="$PWD/release/v$version"
key="$HOME/.tauri/tzKflickrmanager.key"
[[ -s "$key" && -s "$key.pub" ]] || { echo "找不到本機更新簽章金鑰"; exit 1; }
[[ "$(cat "$key.pub")" == "$(node -p "require('./src-tauri/tauri.conf.json').plugins.updater.pubkey")" ]] || exit 1
if [[ "${1:-}" != --package-only ]]; then
  export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/build"
  npm run build
  node_modules/.bin/tauri build --bundles app --ci
  node_modules/.bin/tauri build --bundles nsis --target x86_64-pc-windows-gnu --ci
fi
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/root" "$out"
app=tzKflickrmanager.app
mac=tzKflickrmanager-macOS-arm64
win=tzKflickrmanager-Windows-x64-setup.exe
ditto --norsrc --noextattr "$CARGO_TARGET_DIR/release/bundle/macos/$app" "$stage/root/$app"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$stage/root/$app/Contents/Info.plist")" == "$version" ]]
codesign --force --deep --sign - "$stage/root/$app"
codesign --verify --strict --deep "$stage/root/$app"
pkgbuild --analyze --root "$stage/root" "$stage/apps.plist"
for action in 'Set :0:BundleIsRelocatable false' 'Set :0:BundleIsVersionChecked true' 'Set :0:BundleOverwriteAction upgrade'; do
  /usr/libexec/PlistBuddy -c "$action" "$stage/apps.plist"
done
pkgbuild --root "$stage/root" --component-plist "$stage/apps.plist" --scripts packaging/macos --install-location /Applications/FlickrManager --identifier local.personal.albumindex.pkg --version "$version" "$stage/manager.pkg"
productbuild --distribution packaging/distribution.xml --package-path "$stage" "$out/$mac.pkg"
COPYFILE_DISABLE=1 tar -czf "$out/$mac.app.tar.gz" -C "$stage/root" "$app"
cp "$CARGO_TARGET_DIR/x86_64-pc-windows-gnu/release/bundle/nsis/tzKflickrmanager_${version}_x64-setup.exe" "$out/$win"
for asset in "$mac.app.tar.gz" "$win"; do
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD='' node_modules/.bin/tauri signer sign -f "$key" --app-version "$version" "$out/$asset" >/dev/null
done
node scripts/manifest.mjs "$version" "$out"
(cd "$out"; shasum -a 256 "$mac.pkg" "$mac.app.tar.gz" "$win" "$win.sig" "$mac.app.tar.gz.sig" latest.json > SHA256SUMS.txt; shasum -a 256 -c SHA256SUMS.txt)
cargo run --locked -p album-index --example verify_release -- "$out"
