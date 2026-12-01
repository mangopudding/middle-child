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

// ---------------------------------------------------------------------------------------------
// Administrator guide: docs/admin-guide.md → docs/admin-site/index.html (published page)
//                                          → docs/lever-admin-guide.html (self-contained file)
// ---------------------------------------------------------------------------------------------
import { Marked } from "marked";

const USER_GUIDE_URL = "https://claude.ai/artifact/FTrZyjGAzfUwaFppXb3kss";
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const slug = (s) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z]+;/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function renderAdminGuide({ published }) {
  const md = readFileSync(new URL("admin-guide.md", root), "utf8");
  const toc = [];
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth, text }) {
        const html = this.parser.parseInline(tokens);
        if (depth === 1) return `<h1>${html}</h1>\n`;
        const id = slug(text);
        if (depth === 2) toc.push({ id, html });
        return `<h${depth} id="${id}">${html}</h${depth}>\n`;
      },
      code({ text, lang }) {
        if (lang === "mermaid") return `<pre class="mermaid">${esc(text)}</pre>\n`;
        return `<div class="code"><pre><code${lang ? ` class="language-${lang}"` : ""}>${esc(text)}</code></pre></div>\n`;
      },
      link({ href, tokens }) {
        const label = this.parser.parseInline(tokens);
        if (published && href.endsWith(".md")) return `${label} (<code>docs/${esc(href)}</code> in the repository)`;
        if (published && href === "lever-user-guide.html") href = USER_GUIDE_URL;
        return `<a href="${esc(href)}">${label}</a>`;
      },
    },
  });
  const body = marked
    .parse(md)
    .replace(/<table>/g, '<div class="table"><table>')
    .replace(/<\/table>/g, "</table></div>");
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  const tpl = readFileSync(new URL("admin-guide.template.html", root), "utf8");
  return tpl
    .replace("__VERSION__", version)
    .replace("__TOC__", toc.map((t) => `<li><a href="#${t.id}">${t.html}</a></li>`).join(""))
    .replace("__CONTENT__", body);
}

mkdirSync(new URL("admin-site/", root), { recursive: true });
writeFileSync(new URL("admin-site/index.html", root), renderAdminGuide({ published: true }).replace("<!--__EXTRA__-->", ""));
const adminStandalone = renderAdminGuide({ published: false })
  .replace(
    "<!--__EXTRA__-->",
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/mermaid/10.9.1/mermaid.min.js"></script>\n' +
      '<script>if (window.mermaid) mermaid.initialize({ startOnLoad: true, theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "neutral" });</script>',
  );
writeFileSync(
  new URL("lever-admin-guide.html", root),
  '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' +
    adminStandalone.replace(/<\/style>/, "</style>\n</head>\n<body>") +
    "\n</body>\n</html>\n",
);
console.log("Built the administrator guide (docs/lever-admin-guide.html, docs/admin-site/index.html).");

// ---------------------------------------------------------------------------------------------
// Overview page: docs/overview.template.html → docs/overview-site/index.html (published page)
//                                            → docs/lever-assistant-overview.html (self-contained file)
// ---------------------------------------------------------------------------------------------
const ADMIN_GUIDE_URL = "https://claude.ai/artifact/RqEaYjJKa81fDVDVCycu4D";
function renderOverview({ published }) {
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  return readFileSync(new URL("overview.template.html", root), "utf8")
    .replaceAll("__VERSION__", version)
    .replaceAll("__USER_GUIDE__", published ? USER_GUIDE_URL : "lever-user-guide.html")
    .replaceAll("__ADMIN_GUIDE__", published ? ADMIN_GUIDE_URL : "lever-admin-guide.html");
}
mkdirSync(new URL("overview-site/", root), { recursive: true });
writeFileSync(new URL("overview-site/index.html", root), renderOverview({ published: true }));
writeFileSync(
  new URL("lever-assistant-overview.html", root),
  '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' +
    renderOverview({ published: false }).replace(/<\/style>/, "</style>\n</head>\n<body>") +
    "\n</body>\n</html>\n",
);
console.log("Built the overview page (docs/lever-assistant-overview.html, docs/overview-site/index.html).");
