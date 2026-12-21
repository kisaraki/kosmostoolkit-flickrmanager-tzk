import { readFileSync, writeFileSync } from "node:fs";
const [version, dir] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid version");
const platforms = {};
for (const [target, asset] of Object.entries({
  "darwin-aarch64": "tzKflickrmanager-macOS-arm64.app.tar.gz",
  "windows-x86_64": "tzKflickrmanager-Windows-x64-setup.exe",
})) {
  const signature = readFileSync(dir + "/" + asset + ".sig", "utf8").trim();
  if (
    !Buffer.from(signature, "base64")
      .toString()
      .includes("version:" + version)
  )
    throw Error("Missing signed version");
  platforms[target] = {
    signature,
    url:
      "https://github.com/kisaraki/kosmostoolkit-flickrmanager-tzk/releases/download/v" +
      version +
      "/" +
      asset,
  };
}
writeFileSync(
  dir + "/latest.json",
  JSON.stringify(
    {
      version,
      notes: "tzKflickrmanager " + version,
      pub_date: new Date().toISOString(),
      platforms,
    },
    null,
    2,
  ) + "\n",
);
