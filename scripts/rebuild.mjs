// Run through npm so Windows can use the same npm CLI without invoking a shell.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--check")) {
  console.error("npm run rebuild [-- --check]");
  process.exit(2);
}

const read = (name) => JSON.parse(readFileSync(name, "utf8"));
const inputs = read("scripts/rebuild-inputs.json");
const missing = inputs.filter((file) => {
  const stat = statSync(file, { throwIfNoEntry: false });
  return !stat?.isFile() || !stat.size;
});
if (missing.length)
  throw Error("重建檔案缺少或為空，請從同一提交補回 " + missing.join("、"));
console.log("已核對重建必要檔案", inputs.length);
const npm = process.env.npm_execpath;

function run(program, argv, capture = false) {
  console.log(
    ">",
    program === process.execPath ? "npm" : program,
    (program === process.execPath ? argv.slice(1) : argv).join(" "),
  );
  try {
    return execFileSync(program, argv, {
      stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
      encoding: "utf8",
    });
  } catch (e) {
    if (e.code === "ENOENT") console.error("找不到工具", program);
    process.exit(e.status || 1);
  }
}

if (!npm) throw Error("請從根目錄執行 npm run rebuild");
console.log(process.platform, process.arch, "Node", process.version);
run(process.execPath, [npm, "--version"]);
run("rustc", ["-Vv"]);
run("cargo", ["--version"]);
const metadata = JSON.parse(
  run(
    "cargo",
    ["metadata", "--format-version", "1", "--no-deps", "--offline", "--locked"],
    true,
  ),
);
const config = read("src-tauri/tauri.conf.json");
const lock = read("package-lock.json");
const manifest = read("package.json");
const expected = { "album-index": "src-tauri", "flickr-core": "flickr-core" };
const members = metadata.packages.filter((p) =>
  metadata.workspace_members.includes(p.id),
);
if (
  [manifest, lock, lock.packages[""]].some(
    (p) => p.name !== "tzkflickrmanager",
  ) ||
  !/--port\s+1420(?:\s|$)/.test(manifest.scripts?.dev) ||
  config.productName !== "tzKflickrmanager" ||
  config.identifier !== "local.personal.albumindex" ||
  config.mainBinaryName !== "tzKflickrmanager" ||
  config.build.frontendDist !== "../dist" ||
  config.build.devUrl !== "http://127.0.0.1:1420" ||
  members.length !== Object.keys(expected).length ||
  Object.entries(expected).some(
    ([name, dir]) =>
      !members.some(
        (p) =>
          p.name === name &&
          p.manifest_path === join(metadata.workspace_root, dir, "Cargo.toml"),
      ),
  )
)
  throw Error(
    "專案識別或 Rust 工作區不符，請使用完整的 tzKflickrmanager 原始碼。",
  );
const versions = [
  manifest.version,
  lock.version,
  lock.packages[""].version,
  members.find((p) => p.name === "album-index")?.version,
];
if (versions.some((v) => v !== config.version))
  throw Error("主程式版本不一致，請核對 npm、Rust 及 Tauri 設定。");
console.log(config.productName, config.version, "→", metadata.target_directory);
if (args[0] === "--check") process.exit(0);

const bundle = { darwin: "app", win32: "nsis" }[process.platform];
if (!bundle) throw Error("桌面封裝請使用 macOS 或 Windows。");
run(process.execPath, [npm, "ci"]);
run(process.execPath, [npm, "run", "build"]);
run(process.execPath, [npm, "test"]);
run(process.execPath, [
  npm,
  "run",
  "tauri",
  "--",
  "build",
  "--ci",
  "--bundles",
  bundle,
  "--",
  "--locked",
]);
const dir = join(
  metadata.target_directory,
  process.env.CARGO_BUILD_TARGET || "",
  "release",
  "bundle",
);
const artifact =
  bundle === "app"
    ? join(dir, "macos", config.productName + ".app")
    : join(
        dir,
        "nsis",
        config.productName + "_" + config.version + "_x64-setup.exe",
      );
const binary =
  bundle === "app"
    ? join(artifact, "Contents", "MacOS", config.mainBinaryName)
    : artifact;
if (!statSync(binary).size) throw Error("產物為空 " + binary);
console.log("已重建，尚未安裝", artifact);
