// Export one committed tree. This command never builds, installs or uploads.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8" }).trimEnd();

if (process.argv.length !== 2)
  throw Error("用法為 node scripts/handoff.mjs，只匯出目前的 HEAD。");
if (git("rev-parse", "--show-prefix"))
  throw Error("目前專案位於另一個倉庫內。請使用專案本身的 Git 副本。");
const rev = git("rev-parse", "--verify", "HEAD^{commit}");
if (git("status", "--porcelain", "--untracked-files=no"))
  throw Error("已追蹤檔案有變更。請從指定提交的乾淨副本匯出。");
const entries = new Set(git("ls-tree", "-rz", "--name-only", rev).split("\0"));
const inputs = JSON.parse(git("show", rev + ":scripts/rebuild-inputs.json"));
const missing = inputs.filter((file) => !entries.has(file));
if (missing.length) throw Error("提交缺少重建檔案 " + missing.join("、"));
const listed = new Set(inputs);
const omitted = [...entries].filter(
  (file) =>
    /^(src|src-tauri|scripts|flickr-core|packaging)\//.test(file) &&
    !file.startsWith("src-tauri/icons/") &&
    !listed.has(file),
);
if (omitted.length)
  throw Error(
    "請將新增的原始碼或工具列入 scripts/rebuild-inputs.json " +
      omitted.join("、"),
  );
const version = JSON.parse(git("show", rev + ":package.json")).version;
const short = rev.slice(0, 12);
mkdirSync("release", { recursive: true });
const dir = mkdtempSync(join("release", "handoff-" + short + "-"));
const zip = "tzKflickrmanager-source-" + short + ".zip";
const path = join(dir, zip);
git(
  "-c",
  "core.autocrlf=false",
  "archive",
  "--format=zip",
  "--prefix=tzKflickrmanager/",
  "--output=" + path,
  rev,
);
const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
writeFileSync(join(dir, "SHA256SUMS.txt"), digest + "  " + zip + "\n");
writeFileSync(
  join(dir, "HANDOFF.txt"),
  [
    "tzKflickrmanager " + version,
    "Git commit  " + rev,
    "ZIP  " + zip,
    "SHA-256  " + digest,
    "",
    "先核對來源和 ZIP 的 SHA-256，再解壓至新目錄。解壓後以 tzKflickrmanager 為工作區。",
    "將 Agent.md 的重建任務交給 Codex 或其他 AI，指定目標作業系統和處理器。",
    "請依 AGENTS.md 與 handbook/REBUILD.md 重建，依 handbook/ACCEPTANCE.md 交付紀錄。",
    "先執行 npm run rebuild -- --check，通過後執行 npm run rebuild。Windows 使用 npm.cmd。",
    "獨立建置 tzKflickrmanager，無須登入或使用發行私鑰。",
    "這是原始碼匯出紀錄。建置及平台驗收結果另附。",
    "",
  ].join("\n"),
);
console.log("已匯出", rev, "至", dir);
console.log("未追蹤檔案不在 ZIP 內。交付前請檢查內容，並另行提供校驗碼。");
