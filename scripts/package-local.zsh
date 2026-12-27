#!/bin/zsh
set -eu
cd "${0:A:h:h}"
mac="$HOME/Applications/FlickrManager"
win=release/Windows-x64
mkdir -p release
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
zip -q -r -X "$stage/FlickrManager-source.zip" \
  .cargo/config.toml .gitignore Cargo.toml Cargo.lock package.json package-lock.json tsconfig.json README.md LICENSE Agent.md AGENTS.md handbook \
  src packaging docs .github src-tauri/{build.rs,Cargo.toml,src,icons,capabilities,windows,examples,tauri.conf.json} icon.svg index.html scripts \
  flickr-core/{Cargo.toml,src} jury/{icon.svg,index.html,vite.config.mjs,src} jury/src-tauri/{build.rs,Cargo.toml,src,icons,capabilities,tauri.conf.json,examples} \
  -x '*.DS_Store' '*/._*' '*.key' '*.pem' '*/.env*' '*.log' '*.local'
mv "$stage/FlickrManager-source.zip" release/
unzip -tq release/FlickrManager-source.zip
if [[ "${1:-}" == "--source-only" ]]; then
  (cd release && shasum -a 256 FlickrManager-*.zip > SHA256.txt)
  exit 0
fi
mkdir -p "$mac"
folder="$stage/FlickrManager"
mkdir "$folder"
build="${CARGO_TARGET_DIR:-target}"
for title in "tzKflickrmanager" "Frame Jury"; do
  ditto --norsrc --noextattr "$build/release/bundle/macos/$title.app" "$folder/$title.app"
  codesign --force --deep --sign - "$folder/$title.app"
  ditto "$folder/$title.app" "$mac/$title.app"
  codesign --verify --deep --strict "$mac/$title.app"
done
cp scripts/啟動本機評審.command "$folder/"
chmod +x "$folder/啟動本機評審.command"
cp "$folder/啟動本機評審.command" "$mac/"
for dest in "$mac" "$folder"; do
  mkdir -p "$dest/handbook"
  cp README.md LICENSE "$dest/"
  cp handbook/USAGE.md "$dest/handbook/"
done
ditto -c -k --norsrc --noextattr --keepParent "$folder" release/FlickrManager-macOS-arm64.zip
unzip -tq release/FlickrManager-macOS-arm64.zip
if [[ "${1:-}" == "--with-windows" ]]; then
  mkdir -p "$win"
  out="$build/x86_64-pc-windows-gnu/release"
  cp "$out/album-index.exe" "$win/tzKflickrmanager.exe"
  cp "$out/frame-jury.exe" "$win/Frame Jury.exe"
  cp "$out/WebView2Loader.dll" "$win/"
  mkdir -p "$win/handbook"
  cp README.md LICENSE "$win/"
  cp handbook/USAGE.md "$win/handbook/"
  file "$win"/*.exe "$win"/*.dll
  (
    cd release
    zip -q -X "$stage/FlickrManager-Windows-x64.zip" "Windows-x64/tzKflickrmanager.exe" "Windows-x64/Frame Jury.exe" Windows-x64/{WebView2Loader.dll,README.md,LICENSE,handbook/USAGE.md}
    mv "$stage/FlickrManager-Windows-x64.zip" .
    unzip -tq "FlickrManager-Windows-x64.zip"
  )
fi
(cd release && shasum -a 256 FlickrManager-*.zip > SHA256.txt)
