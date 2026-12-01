// Build the Claude Desktop extensions (.mcpb) for both setups.
//
//   npm run build:extension
//
// Produces, in build/extensions/:
//   lever-assistant-<version>.mcpb             standard setup, for everyone
//   lever-assistant-restricted-<version>.mcpb  restricted setup, for named users only
//
// Each bundle contains the compiled server, its production dependencies, the icon and a manifest.
// Claude Desktop asks for the API key at install time, keeps it in the OS credential store, and
// passes it to the server as LEVER_API_KEY. The setup (LEVER_PROFILE) is fixed per bundle, so a
// standard user can't switch themselves to restricted from the settings screen.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../dist/server.js";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const REPO = "https://github.com/mangopudding/middle-child";
const out = new URL("build/extensions/", root);
rmSync(new URL("build/", root), { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/** Settings every user sees in Claude Desktop when installing either extension. */
const COMMON_SETTINGS = {
  lever_api_key: {
    type: "string",
    title: "Lever API key",
    description: "The key your IT team gave you. Claude Desktop stores it securely and never shows it again.",
    sensitive: true,
    required: true,
  },
  user_email: {
    type: "string",
    title: "Your Lever email (optional)",
    description: "The email you sign in to Lever with. Lets the assistant answer questions about your jobs and interviews without asking who you are.",
    required: false,
  },
  time_zone: {
    type: "string",
    title: "Time zone (optional)",
    description: "For dates like 2026-03-31, for example America/New_York. Leave blank to use this computer's time zone.",
    required: false,
  },
};

const VARIANTS = [
  {
    profile: "standard",
    name: "lever-assistant",
    display: "Lever Assistant",
    description: "Ask Claude about Lever candidates, jobs, interviews, feedback and offers. Read-only.",
    settings: COMMON_SETTINGS,
    env: {},
  },
  {
    profile: "restricted",
    name: "lever-assistant-restricted",
    display: "Lever Assistant (Restricted)",
    description:
      "Read-only Lever access for named recruiting-operations, HR and compliance users, including confidential records.",
    settings: {
      ...COMMON_SETTINGS,
      include_confidential: {
        type: "boolean",
        title: "Include confidential records",
        description: "Include confidential jobs, candidates and requisitions by default. Needs a key with confidential access.",
        default: true,
        required: false,
      },
      enable_eeo_pii: {
        type: "boolean",
        title: "EEO answers linked to names",
        description: "Only turn on if HR / Compliance has approved it for your role. Never for hiring decisions.",
        default: false,
        required: false,
      },
    },
    env: {
      LEVER_INCLUDE_CONFIDENTIAL: "${user_config.include_confidential}",
      LEVER_ENABLE_EEO_PII: "${user_config.enable_eeo_pii}",
    },
  },
];

const LONG_DESCRIPTION = `The Lever assistant lets Claude look up candidates, jobs, interviews, feedback and offers in Lever,
read resumes, and work out pipeline counts and time in stage, from a plain-English question. It only ever reads
from Lever: it cannot move candidates, send email or change any record.

Your IT team will give you a Lever API key to paste in when you install it. Questions about "my jobs" use your
Lever email, which you can enter here or tell the assistant once.

Guides: ${REPO}/blob/master/docs/lever-assistant-overview.html`;

/** Tools as the server registers them for this setup, for the manifest's tool list. */
async function toolsFor(profile) {
  const stub = { get: async () => ({}), list: async () => ({ data: [] }), download: async () => ({}) };
  const server = createServer(stub, { profile, eeoPiiEnabled: true });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "build", version: "0" });
  await Promise.all([server.connect(b), client.connect(a)]);
  const { tools } = await client.listTools();
  await client.close();
  const firstSentence = (s = "") => (s.match(/^.*?[.!?](\s|$)/)?.[0] ?? s).trim();
  return tools.map((t) => ({ name: t.name, description: firstSentence(t.description) }));
}

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString();

for (const v of VARIANTS) {
  const stage = new URL(`build/stage/${v.name}/`, root);
  mkdirSync(new URL("server/", stage), { recursive: true });

  // Compiled server only (no source maps), plus the icon.
  for (const f of readdirSync(new URL("dist/", root))) {
    if (f.endsWith(".js")) copyFileSync(new URL(`dist/${f}`, root), new URL(`server/${f}`, stage));
  }
  copyFileSync(new URL("extension/icon.png", root), new URL("icon.png", stage));

  // Production dependencies, installed from the lockfile so the bundle matches what was tested.
  const stagePkg = { ...pkg, scripts: {}, bin: undefined };
  writeFileSync(new URL("package.json", stage), JSON.stringify(stagePkg, null, 2) + "\n");
  copyFileSync(new URL("package-lock.json", root), new URL("package-lock.json", stage));
  run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"], stage);

  const manifest = {
    manifest_version: "0.3",
    name: v.name,
    display_name: v.display,
    version: pkg.version,
    description: v.description,
    long_description: LONG_DESCRIPTION,
    author: { name: "mangopudding", url: "https://github.com/mangopudding" },
    repository: { type: "git", url: `${REPO}.git` },
    homepage: REPO,
    documentation: `${REPO}#readme`,
    icon: "icon.png",
    server: {
      type: "node",
      entry_point: "server/index.js",
      mcp_config: {
        command: "node",
        args: ["${__dirname}/server/index.js"],
        env: {
          LEVER_PROFILE: v.profile,
          LEVER_API_KEY: "${user_config.lever_api_key}",
          LEVER_USER_EMAIL: "${user_config.user_email}",
          LEVER_TIMEZONE: "${user_config.time_zone}",
          ...v.env,
        },
      },
    },
    tools: await toolsFor(v.profile),
    keywords: ["lever", "ats", "recruiting", "hiring", "read-only"],
    license: pkg.license,
    compatibility: { platforms: ["darwin", "win32"], runtimes: { node: ">=20.0.0" } },
    user_config: v.settings,
  };
  writeFileSync(new URL("manifest.json", stage), JSON.stringify(manifest, null, 2) + "\n");

  const stagePath = stage.pathname;
  process.stdout.write(run("npx", ["--no-install", "mcpb", "validate", `${stagePath}manifest.json`], root));
  const bundle = `${out.pathname}${v.name}-${pkg.version}.mcpb`;
  run("npx", ["--no-install", "mcpb", "pack", stagePath, bundle], root);
  console.log(`Built ${bundle.replace(root.pathname, "")} (${v.profile} setup, ${manifest.tools.length} tools)`);
}
