// Build the end-user guide from docs/use-cases.src.mjs + docs/guide.template.html.
// Outputs:
//   docs/site/index.html       page for publishing (loads use-cases.json beside it)
//   docs/site/use-cases.json   the 500 use cases, one record per line
//   docs/lever-user-guide.html self-contained HTML5 file (data inlined), opens offline by double-click
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { CATEGORIES, TOOLS } from "../docs/use-cases.src.mjs";

const root = new URL("../docs/", import.meta.url);
const template = readFileSync(new URL("guide.template.html", root), "utf8");

const cats = CATEGORIES.map(([id, name, blurb]) => ({ id, name, blurb }));
const records = [];
let n = 0;
for (const [cat, , , items] of CATEGORIES) {
  if (items.length !== 20) throw new Error(`${cat} has ${items.length} use cases, expected 20`);
  for (const [persona, title, prompt, tools, needs = ""] of items) {
    const codes = tools.split(" ").filter(Boolean);
    for (const c of codes) if (!TOOLS[c]) throw new Error(`Unknown tool code "${c}" in "${title}"`);
    records.push({
      id: ++n,
      cat,
      persona,
      title,
      prompt,
      tools: codes.map((c) => TOOLS[c]),
      needs: needs.split(" ").filter(Boolean),
    });
  }
}
if (records.length !== 500) throw new Error(`Expected 500 use cases, got ${records.length}`);
const titles = new Set(records.map((r) => r.title));
if (titles.size !== records.length) throw new Error("Duplicate use-case titles");

const json = "[\n" + records.map((r) => JSON.stringify(r)).join(",\n") + "\n]\n";
const page = template.replace("/*__CATS__*/[]", JSON.stringify(cats));
if (page === template) throw new Error("CATS marker not found in template");

mkdirSync(new URL("site/", root), { recursive: true });
writeFileSync(new URL("site/use-cases.json", root), json);
writeFileSync(new URL("site/index.html", root), page.replace("<!--__DATA__-->", ""));

// Standalone: add the document skeleton (the artifact host adds its own) and inline the data.
const safeJson = JSON.stringify(records).replace(/</g, "\\u003c");
const standalone =
  '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' +
  page.replace(/<\/style>/, "</style>\n</head>\n<body>").replace(
    "<!--__DATA__-->",
    `<script type="application/json" id="uc-data">${safeJson}</script>`,
  ) +
  "\n</body>\n</html>\n";
// The data script must come before the main script runs; move it to the top of <body>.
const fixed = standalone
  .replace(`<script type="application/json" id="uc-data">${safeJson}</script>`, "")
  .replace("<body>", `<body>\n<script type="application/json" id="uc-data">${safeJson}</script>`);
writeFileSync(new URL("lever-user-guide.html", root), fixed);

const by = (k) => records.reduce((a, r) => ((a[r[k]] = (a[r[k]] || 0) + 1), a), {});
console.log(`Built ${records.length} use cases in ${cats.length} topics. Personas: ${JSON.stringify(by("persona"))}`);
console.log(`Needs extra setup: ${records.filter((r) => r.needs.length).length}`);
