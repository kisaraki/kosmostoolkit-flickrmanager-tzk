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
