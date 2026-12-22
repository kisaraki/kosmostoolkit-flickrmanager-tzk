export function parseHelp(readme: string) {
  const body =
    readme.split("<!-- HELP:START -->")[1]?.split("<!-- HELP:END -->")[0] ?? "";
  return body
    .split(/^### /m)
    .slice(1)
    .map((section) => {
      const [title, principle, ...table] = section
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.trim());
      const rows = table.slice(2).map((line) =>
        line
          .split("|")
          .slice(1, -1)
          .map((cell) => cell.trim()),
      );
      return { title, principle, rows };
    });
}
export function searchHelp(
  sections: ReturnType<typeof parseHelp>,
  query: string,
) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return sections
    .map((s) => ({
      ...s,
      rows: s.rows.filter((row) => {
        const value = [s.title, s.principle, ...row].join(" ").toLowerCase();
        return terms.every((term) => value.includes(term));
      }),
    }))
    .filter((s) => s.rows.length);
}
