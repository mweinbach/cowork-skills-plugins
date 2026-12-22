#!/usr/bin/env node
/**
 * sync-native-office.mjs — copy Cowork's built-in Office and PDF skills into workspace-tools.
 *
 * The guides under `native/` describe the app's own `doc_*`, `sheet_*`, `slides_*`, and `pdf_*`
 * tools. The app repository owns them, so change them there and copy them with this script.
 *
 * Usage:  node scripts/sync-native-office.mjs <agent-coworker checkout> [--check]
 * Exit:   0 = in sync, 1 = different (with --check), 2 = usage error.
 */
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const SKILLS = {
  documents: "documents",
  pdf: "pdfs",
  presentations: "presentations",
  spreadsheets: "spreadsheets",
};
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n+/;

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const source = args.find((arg) => !arg.startsWith("--"));
if (!source) {
  console.error("Usage: node scripts/sync-native-office.mjs <agent-coworker checkout> [--check]");
  process.exit(2);
}

async function guideFiles(builtIn) {
  const root = path.join(source, "skills", builtIn);
  const skill = await fs.readFile(path.join(root, "SKILL.md"), "utf8");
  if (!FRONTMATTER.test(skill)) throw new Error(`${builtIn}/SKILL.md has no frontmatter.`);
  const files = new Map([["guide.md", skill.replace(FRONTMATTER, "")]]);
  const references = path.join(root, "references");
  for (const name of (await fs.readdir(references).catch(() => [])).sort()) {
    files.set(`references/${name}`, await fs.readFile(path.join(references, name), "utf8"));
  }
  return files;
}

async function existingFiles(root) {
  const names = await fs.readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  return names
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .map((name) => name.split(path.sep).join("/"));
}

const different = [];
for (const [skill, builtIn] of Object.entries(SKILLS)) {
  const target = path.join("plugins", "workspace-tools", "skills", skill, "native");
  const files = await guideFiles(builtIn);
  for (const [name, content] of files) {
    const file = path.join(target, name);
    if ((await fs.readFile(file, "utf8").catch(() => null)) === content) continue;
    different.push(file);
    if (checkOnly) continue;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, "utf8");
  }
  for (const name of await existingFiles(target)) {
    if (files.has(name)) continue;
    different.push(path.join(target, name));
    if (!checkOnly) await fs.rm(path.join(target, name));
  }
}

if (different.length === 0) {
  console.log("The native guides match the app.");
} else {
  for (const file of different) console.log(`${checkOnly ? "Differs" : "Updated"}: ${file}`);
  if (checkOnly) process.exit(1);
}
