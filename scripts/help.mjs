// Keep the offline guide and the public README in sync.
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
const { help } = JSON.parse(
  readFileSync(new URL("src/messages.json", root), "utf8"),
);
const path = new URL("README.md", root);
const text = readFileSync(path, "utf8");
const start = "<!-- HELP:START -->",
  end = "<!-- HELP:END -->";
if (
  text.split(start).length !== 2 ||
  text.split(end).length !== 2 ||
  text.indexOf(start) > text.indexOf(end)
)
  throw Error("Check README HELP markers");
const sections = help["zh-Hant"].map(({ title, principle, rows }) =>
  [
    "### " + title,
    "",
    principle,
    "",
    "| 欄位或按鈕 | 操作方式 | 原理與影響 |",
    "| --- | --- | --- |",
    ...rows.map((row) => "| " + row.join(" | ") + " |"),
  ].join("\n"),
);
const result = [
  text.split(start)[0] + start,
  ...sections,
  end + text.split(end)[1],
].join("\n\n");
if (result !== text) writeFileSync(path, result);
