import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(path, "utf8");

test("handoff documents link to existing local files and sections", () => {
  const pages = [
    "README.md",
    "Agent.md",
    "AGENTS.md",
    ...readdirSync(resolve(root, "handbook"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => "handbook/" + name),
  ];
  for (const page of pages) {
    const path = resolve(root, page);
    for (const [, href] of read(path).matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https?:\/\//.test(href)) continue;
      const [file, anchor] = href.split("#");
      const target = file ? resolve(dirname(path), file) : path;
      const message = page + " → " + href;
      assert.ok(!relative(root, target).startsWith(".."), message);
      assert.ok(statSync(target, { throwIfNoEntry: false }), message);
      if (!anchor) continue;
      // The handbook links to unique, plain headings.
      const headings = [...read(target).matchAll(/^#+ (.+)$/gm)].map(
        ([, heading]) => heading.trim().toLowerCase().replaceAll(" ", "-"),
      );
      assert.ok(headings.includes(anchor), message);
    }
  }
});

test("a source archive has the standalone manager, build inputs and the documented tools", () => {
  const files: string[] = JSON.parse(
    read(resolve(root, "scripts/rebuild-inputs.json")),
  );
  assert.equal(new Set(files).size, files.length);
  const required = [
    "icon.svg",
    "src/studio.tsx",
    "Agent.md",
    "AGENTS.md",
    "README.md",
    "package.json",
    "Cargo.lock",
    "package-lock.json",
    "src/entry.ts",
    "src/messages.json",
    "src/i18n.ts",
    "src/language.ts",
    "scripts/help.mjs",
    "flickr-core/src/locale.rs",
    "src/quickPanel.tsx",
    "src-tauri/capabilities/quick.json",
    "src-tauri/src/tray.rs",
    "scripts/rebuild.mjs",
    "scripts/handoff.mjs",
    "scripts/rebuild-inputs.json",
    "flickr-core/src/lib.rs",
  ];
  assert.ok(files.every((file) => !file.startsWith("jury/")));
  assert.equal(
    statSync(resolve(root, "jury"), { throwIfNoEntry: false }),
    undefined,
  );
  const workspace = read(resolve(root, "Cargo.toml"));
  assert.doesNotMatch(workspace, /jury/);
  for (const script of [
    "package.json",
    "tsconfig.json",
    "scripts/rebuild.mjs",
    "scripts/handoff.mjs",
    "scripts/build-windows.ps1",
    "src-tauri/tauri.conf.json",
    ".github/workflows/installers.yml",
    "scripts/dev-mac.mjs",
    "scripts/package-local.zsh",
    "scripts/release.zsh",
  ]) {
    assert.doesNotMatch(
      read(resolve(root, script)),
      /jury|ollama|1421/i,
      script,
    );
  }
  {
    const native = "src-tauri/";
    const config = JSON.parse(read(resolve(root, native + "tauri.conf.json")));
    required.push(
      "index.html",
      "src/main.tsx",
      native + "build.rs",
      native + "Cargo.toml",
      native + "src/main.rs",
      native + "capabilities/default.json",
      ...config.bundle.icon.map((icon: string) => native + icon),
    );
    const hook = config.bundle.windows?.nsis?.installerHooks;
    if (hook) required.push(native + hook);
  }
  for (const file of required)
    assert.ok(files.includes(file), "交接清單漏列 " + file);
  for (const file of files) {
    const stat = statSync(resolve(root, file), { throwIfNoEntry: false });
    assert.ok(
      stat?.isFile() && stat.size > 0,
      "缺少重建檔案或檔案為空 " + file,
    );
  }
});
