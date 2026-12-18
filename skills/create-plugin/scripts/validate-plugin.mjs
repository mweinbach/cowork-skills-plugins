#!/usr/bin/env node
/**
 * validate-plugin.mjs — check that a directory is a valid Cowork plugin.
 *
 * Reproduces the rules Cowork's Rust plugin loader enforces: a strict .cowork-plugin/plugin.json
 * (kebab-case `name`, no unrecognized keys), `mcpServers`/`apps` as path strings, every declared
 * path resolving inside the plugin root, and each bundled skills/<dir>/SKILL.md passing frontmatter
 * checks. See ../references/schema.md and ../references/mcp-and-apps.md for the full rules.
 *
 * Standalone: no dependencies; runs under `node` (including the Cowork-managed runtime) or `bun`.
 *
 * Usage:  node validate-plugin.mjs <plugin-root>
 * Exit:   0 = valid, 1 = invalid, 2 = usage/IO error.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FRONTMATTER_RE = /^\uFEFF?---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/;
const MANIFEST_KEYS = new Set([
  "name", "version", "description", "author", "homepage", "repository",
  "license", "keywords", "skills", "mcpServers", "apps", "interface",
]);
const INTERFACE_STRING_KEYS = new Set([
  "displayName", "shortDescription", "longDescription", "developerName", "category",
  "websiteURL", "privacyPolicyURL", "termsOfServiceURL", "brandColor", "composerIcon", "logo",
]);
const INTERFACE_ARRAY_KEYS = new Set(["capabilities", "screenshots"]);
const AUTHOR_KEYS = new Set(["name", "email", "url"]);

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}
function charCount(s) {
  return [...s].length;
}
/** Mirror of app isPathInside: child must be at/under parent, no `..` escape. */
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// --- Zero-dependency YAML 1.2 frontmatter parser (kept inline so create-plugin stays standalone) ---

function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inSingle) {
      if (ch === "'") {
        if (raw[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "[" || ch === "{") depth++;
    else if ((ch === "]" || ch === "}") && depth > 0) depth--;
    else if (ch === "#" && depth === 0 && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function findUnquotedColon(text) {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "[" || ch === "{") depth++;
    else if ((ch === "]" || ch === "}") && depth > 0) depth--;
    else if (ch === ":" && depth === 0) {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) return i;
    }
  }
  return -1;
}

function splitFlowItems(inner, lineNo) {
  const items = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inSingle) {
      if (ch === "'") {
        if (inner[i + 1] === "'") i++;
        else inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === "\\") { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      depth--;
      if (depth < 0) throw new Error(`line ${lineNo}: unexpected '${ch}'`);
    } else if (ch === "," && depth === 0) {
      items.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  if (inSingle || inDouble) throw new Error(`line ${lineNo}: unterminated quoted string`);
  if (depth !== 0) throw new Error(`line ${lineNo}: unclosed flow collection`);
  const tail = inner.slice(start);
  if (tail.trim().length > 0) items.push(tail);
  return items;
}

function parseQuotedKeyOrScalar(raw, lineNo, { allowPlainColon = false } = {}) {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) {
      throw new Error(`line ${lineNo}: unterminated double-quoted string`);
    }
    try {
      return JSON.parse(trimmed);
    } catch (e) {
      throw new Error(`line ${lineNo}: invalid double-quoted string (${e.message})`);
    }
  }
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      throw new Error(`line ${lineNo}: unterminated single-quoted string`);
    }
    const inner = trimmed.slice(1, -1);
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === "'") {
        if (inner[i + 1] === "'") i++;
        else throw new Error(`line ${lineNo}: unexpected single quote inside single-quoted string`);
      }
    }
    return inner.replaceAll("''", "'");
  }
  if (trimmed.startsWith("[")) {
    if (!trimmed.endsWith("]")) throw new Error(`line ${lineNo}: unclosed '['`);
    const inner = trimmed.slice(1, -1).trim();
    if (inner === "") return [];
    return splitFlowItems(inner, lineNo).map((item) => {
      if (item.trim() === "") throw new Error(`line ${lineNo}: empty flow sequence entry`);
      return parseQuotedKeyOrScalar(item, lineNo);
    });
  }
  if (trimmed.startsWith("{")) {
    if (!trimmed.endsWith("}")) throw new Error(`line ${lineNo}: unclosed '{'`);
    const inner = trimmed.slice(1, -1).trim();
    if (inner === "") return {};
    const obj = {};
    for (const entry of splitFlowItems(inner, lineNo)) {
      const colonIdx = findUnquotedColon(entry);
      if (colonIdx === -1) throw new Error(`line ${lineNo}: expected 'key: value' in flow mapping`);
      const k = parseQuotedKeyOrScalar(entry.slice(0, colonIdx), lineNo, { allowPlainColon: true });
      if (typeof k !== "string" || k.length === 0) {
        throw new Error(`line ${lineNo}: mapping key must be a non-empty string`);
      }
      if (Object.hasOwn(obj, k)) throw new Error(`line ${lineNo}: duplicate key "${k}"`);
      const valRaw = entry.slice(colonIdx + 1).trim();
      obj[k] = valRaw === "" ? null : parseQuotedKeyOrScalar(valRaw, lineNo);
    }
    return obj;
  }
  if (!allowPlainColon && /:\s/.test(trimmed)) {
    throw new Error(`line ${lineNo}: unquoted ': ' inside scalar value — quote the string or use a block scalar`);
  }
  if (trimmed === "null" || trimmed === "Null" || trimmed === "NULL" || trimmed === "~") return null;
  if (trimmed === "true" || trimmed === "True" || trimmed === "TRUE") return true;
  if (trimmed === "false" || trimmed === "False" || trimmed === "FALSE") return false;
  if (/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(trimmed)) return Number(trimmed);
  if (/^0x[0-9a-fA-F]+$|^0o[0-7]+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function measureIndent(line, lineNo) {
  let indent = 0;
  while (indent < line.length) {
    if (line[indent] === " ") indent++;
    else if (line[indent] === "\t") throw new Error(`line ${lineNo}: tabs are not allowed for indentation`);
    else break;
  }
  return indent;
}

function parseYamlFrontmatter(yaml) {
  const lines = yaml.split(/\r?\n/);
  let idx = 0;

  function skipIgnored() {
    while (idx < lines.length) {
      const trimmed = lines[idx].trim();
      if (trimmed === "" || trimmed.startsWith("#")) idx++;
      else break;
    }
  }

  function parseBlockScalar(header, parentIndent, lineNo) {
    const style = header[0];
    let chomp = "clip";
    let explicitIndent = 0;
    for (let i = 1; i < header.length; i++) {
      const ch = header[i];
      if (ch === "-") chomp = "strip";
      else if (ch === "+") chomp = "keep";
      else if (ch >= "1" && ch <= "9") explicitIndent = Number(ch);
      else if (!/\s/.test(ch)) throw new Error(`line ${lineNo}: invalid block scalar header "${header}"`);
    }
    const collected = [];
    let contentIndent = explicitIndent > 0 ? parentIndent + explicitIndent : -1;
    while (idx < lines.length) {
      const rawLine = lines[idx];
      if (rawLine.trim() === "") { collected.push(""); idx++; continue; }
      const lineIndent = measureIndent(rawLine, idx + 1);
      if (contentIndent === -1) {
        if (lineIndent <= parentIndent) break;
        contentIndent = lineIndent;
      }
      if (lineIndent < contentIndent) break;
      collected.push(rawLine.slice(contentIndent));
      idx++;
    }
    let trailingEmpty = 0;
    while (trailingEmpty < collected.length && collected[collected.length - 1 - trailingEmpty] === "") {
      trailingEmpty++;
    }
    const body = collected.slice(0, collected.length - trailingEmpty);
    let text;
    if (style === "|") {
      text = body.join("\n");
    } else {
      text = "";
      for (let i = 0; i < body.length; i++) {
        const cur = body[i];
        const prev = i > 0 ? body[i - 1] : null;
        if (i === 0) text = cur;
        else if (cur === "") text += "\n";
        else if (prev === "" || /^\s/.test(cur) || /^\s/.test(prev)) text += `\n${cur}`;
        else text += ` ${cur}`;
      }
    }
    if (chomp === "strip") return text;
    if (chomp === "keep") return `${text}${body.length > 0 ? "\n" : ""}${"\n".repeat(trailingEmpty)}`;
    return body.length > 0 ? `${text}\n` : "";
  }

  function parseBlockSequence(seqIndent) {
    const arr = [];
    while (idx < lines.length) {
      skipIgnored();
      if (idx >= lines.length) break;
      const lineNo = idx + 1;
      const line = lines[idx];
      const indent = measureIndent(line, lineNo);
      if (indent < seqIndent) break;
      if (indent > seqIndent) throw new Error(`line ${lineNo}: unexpected indentation in sequence`);
      const content = line.slice(indent);
      if (!(content === "-" || content.startsWith("- "))) break;
      idx++;
      const rest = stripInlineComment(content.slice(1)).trim();
      if (rest === "") {
        skipIgnored();
        if (idx >= lines.length) { arr.push(null); continue; }
        const nextIndent = measureIndent(lines[idx], idx + 1);
        arr.push(nextIndent > seqIndent ? parseNode(nextIndent) : null);
      } else if (/^[|>][+-1-9]*$/.test(rest)) {
        arr.push(parseBlockScalar(rest, seqIndent, lineNo));
      } else {
        arr.push(parseQuotedKeyOrScalar(rest, lineNo));
      }
    }
    return arr;
  }

  function parseBlockMapping(mapIndent) {
    const obj = {};
    while (idx < lines.length) {
      skipIgnored();
      if (idx >= lines.length) break;
      const lineNo = idx + 1;
      const line = lines[idx];
      const indent = measureIndent(line, lineNo);
      if (indent < mapIndent) break;
      if (indent > mapIndent) throw new Error(`line ${lineNo}: unexpected indentation`);
      const content = line.slice(indent);
      if (content === "-" || content.startsWith("- ")) break;
      const colonIdx = findUnquotedColon(content);
      if (colonIdx === -1) throw new Error(`line ${lineNo}: expected 'key: value' mapping entry`);
      const key = parseQuotedKeyOrScalar(content.slice(0, colonIdx).trim(), lineNo, { allowPlainColon: true });
      if (typeof key !== "string" || key.length === 0) {
        throw new Error(`line ${lineNo}: mapping key must be a non-empty string`);
      }
      if (Object.hasOwn(obj, key)) throw new Error(`line ${lineNo}: duplicate key "${key}"`);
      const rest = stripInlineComment(content.slice(colonIdx + 1)).trim();
      idx++;
      if (rest === "") {
        skipIgnored();
        if (idx >= lines.length) { obj[key] = null; continue; }
        const nextLine = lines[idx];
        const nextIndent = measureIndent(nextLine, idx + 1);
        const nextContent = nextLine.slice(nextIndent);
        if (nextIndent > mapIndent) obj[key] = parseNode(nextIndent);
        else if (nextIndent === mapIndent && (nextContent === "-" || nextContent.startsWith("- "))) {
          obj[key] = parseBlockSequence(nextIndent);
        } else obj[key] = null;
      } else if (/^[|>][+-1-9]*$/.test(rest)) {
        obj[key] = parseBlockScalar(rest, mapIndent, lineNo);
      } else {
        obj[key] = parseQuotedKeyOrScalar(rest, lineNo);
      }
    }
    return obj;
  }

  function parseNode(expectedIndent) {
    skipIgnored();
    if (idx >= lines.length) return null;
    const lineNo = idx + 1;
    const line = lines[idx];
    const indent = measureIndent(line, lineNo);
    if (indent !== expectedIndent) throw new Error(`line ${lineNo}: unexpected indentation`);
    const content = line.slice(indent);
    if (content === "-" || content.startsWith("- ")) return parseBlockSequence(indent);
    if (findUnquotedColon(content) !== -1) return parseBlockMapping(indent);
    idx++;
    return parseQuotedKeyOrScalar(stripInlineComment(content), lineNo);
  }

  skipIgnored();
  if (idx >= lines.length) return null;
  const value = parseNode(measureIndent(lines[idx], idx + 1));
  skipIgnored();
  if (idx < lines.length) throw new Error(`line ${idx + 1}: unexpected trailing content`);
  return value;
}

/** Compact bundled-skill frontmatter check (full depth: create-skill's validate-skill.mjs). */
function checkBundledSkill(skillDir) {
  const errs = [];
  const dirName = path.basename(skillDir);
  const skillMd = path.join(skillDir, "SKILL.md");
  let raw;
  try {
    raw = readFileSync(skillMd, "utf8");
  } catch {
    return [`bundled skill "${dirName}": missing SKILL.md`];
  }
  const m = raw.match(FRONTMATTER_RE);
  if (!m) return [`bundled skill "${dirName}": no YAML frontmatter`];
  let fm;
  try {
    fm = parseYamlFrontmatter(m[1] ?? "");
  } catch (e) {
    return [`bundled skill "${dirName}": invalid YAML frontmatter (${e instanceof Error ? e.message : String(e)})`];
  }
  if (!isPlainObject(fm)) return [`bundled skill "${dirName}": frontmatter must be a mapping`];
  const name = fm.name;
  if (typeof name !== "string" || !NAME_RE.test(name.trim()) || name.trim().length > 64) {
    errs.push(`bundled skill "${dirName}": invalid \`name\``);
  } else if (name.trim() !== dirName) {
    errs.push(`bundled skill "${dirName}": \`name\` "${name.trim()}" must equal directory name`);
  }
  const desc = fm.description;
  if (typeof desc !== "string" || charCount(desc.trim()) < 1 || charCount(desc.trim()) > 1024) {
    errs.push(`bundled skill "${dirName}": \`description\` must be 1–1024 chars`);
  }
  if ("compatibility" in fm && fm.compatibility !== undefined) {
    if (typeof fm.compatibility !== "string" || charCount(fm.compatibility.trim()) < 1 || charCount(fm.compatibility.trim()) > 500) {
      errs.push(`bundled skill "${dirName}": \`compatibility\` must be 1–500 chars`);
    }
  }
  if (isPlainObject(fm.metadata)) {
    for (const [k, v] of Object.entries(fm.metadata)) {
      if (typeof v !== "string") {
        errs.push(`bundled skill "${dirName}": metadata.${k} must be a string (got ${v === null ? "null" : typeof v})`);
      }
    }
  } else if ("metadata" in fm && fm.metadata !== undefined) {
    errs.push(`bundled skill "${dirName}": \`metadata\` must be a string→string mapping`);
  }
  return errs;
}

function main() {
  const target = process.argv[2];
  if (!target || target === "--help" || target === "-h") {
    console[target ? "log" : "error"]("usage: node validate-plugin.mjs <plugin-root>");
    process.exit(target ? 0 : 2);
  }
  const root = path.resolve(target);
  const errors = [];
  const warnings = [];

  try {
    if (!statSync(root).isDirectory()) {
      console.error(`not a directory: ${root}`);
      process.exit(2);
    }
  } catch {
    console.error(`directory not found: ${root}`);
    process.exit(2);
  }

  const manifestPath = path.join(root, ".cowork-plugin", "plugin.json");
  if (!existsSync(manifestPath)) {
    errors.push(`missing manifest: ${manifestPath} (expected .cowork-plugin/plugin.json)`);
    report(root, errors, warnings);
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (e) {
    errors.push(`plugin.json is not valid JSON: ${String(e)}`);
    report(root, errors, warnings);
  }
  if (!isPlainObject(parsed)) {
    errors.push("plugin.json must be a JSON object");
    report(root, errors, warnings);
  }
  const man = parsed;

  // strict top-level keys
  for (const key of Object.keys(man)) {
    if (!MANIFEST_KEYS.has(key)) {
      errors.push(`unknown key "${key}" — the manifest is strict and rejects unrecognized keys`);
    }
  }

  // name (required)
  if (typeof man.name !== "string") {
    errors.push("`name` is required and must be a string");
  } else if (!NAME_RE.test(man.name.trim())) {
    errors.push(`\`name\` "${man.name.trim()}" must match ${NAME_RE} (kebab-case)`);
  }

  // simple optional strings
  for (const key of ["version", "description", "homepage", "repository", "license"]) {
    if (key in man && man[key] !== undefined && !isNonEmptyString(man[key])) {
      errors.push(`\`${key}\`, if present, must be a non-empty string`);
    }
  }

  // keywords
  if ("keywords" in man && man.keywords !== undefined) {
    if (!Array.isArray(man.keywords) || !man.keywords.every(isNonEmptyString)) {
      errors.push("`keywords`, if present, must be an array of non-empty strings");
    }
  }

  // author
  if ("author" in man && man.author !== undefined) {
    const a = man.author;
    if (typeof a === "string") {
      if (a.trim().length < 1) errors.push("`author` string must be non-empty");
    } else if (isPlainObject(a)) {
      for (const k of Object.keys(a)) {
        if (!AUTHOR_KEYS.has(k)) errors.push(`\`author.${k}\` is not allowed (only name, email, url)`);
        else if (a[k] !== undefined && !isNonEmptyString(a[k])) errors.push(`\`author.${k}\` must be a non-empty string`);
      }
    } else {
      errors.push("`author` must be a string or an object {name?, email?, url?}");
    }
  }

  // skills value shape
  if ("skills" in man && man.skills !== undefined) {
    const s = man.skills;
    const ok = isNonEmptyString(s) || (Array.isArray(s) && s.every(isNonEmptyString));
    if (!ok) errors.push("`skills`, if present, must be a path string or array of path strings");
  }

  // mcpServers / apps must be path strings
  if ("mcpServers" in man && man.mcpServers !== undefined && typeof man.mcpServers !== "string") {
    errors.push("`mcpServers` must be a path string to a .mcp.json, not an inline object (see references/mcp-and-apps.md)");
  }
  if ("apps" in man && man.apps !== undefined && typeof man.apps !== "string") {
    errors.push("`apps` must be a path string to a .app.json");
  }

  // interface
  if ("interface" in man && man.interface !== undefined) {
    if (!isPlainObject(man.interface)) {
      errors.push("`interface`, if present, must be an object");
    } else {
      for (const [k, v] of Object.entries(man.interface)) {
        if (INTERFACE_STRING_KEYS.has(k)) {
          if (!isNonEmptyString(v)) errors.push(`\`interface.${k}\` must be a non-empty string`);
        } else if (INTERFACE_ARRAY_KEYS.has(k)) {
          if (!Array.isArray(v) || !v.every(isNonEmptyString)) errors.push(`\`interface.${k}\` must be an array of non-empty strings`);
        } else if (k === "defaultPrompt") {
          if (!isNonEmptyString(v) && !(Array.isArray(v) && v.every(isNonEmptyString))) {
            errors.push("`interface.defaultPrompt` must be a string or array of strings");
          }
        } else {
          errors.push(`\`interface.${k}\` is not an allowed interface key`);
        }
      }
    }
  }

  // path resolution + inside-root + bundled skills
  const skillsDeclared = "skills" in man && man.skills !== undefined;
  const skillsValues = Array.isArray(man.skills)
    ? man.skills
    : typeof man.skills === "string"
      ? [man.skills]
      : ["./skills/"];
  for (const rel of skillsValues) {
    if (typeof rel !== "string") continue;
    const abs = path.resolve(root, rel);
    if (!isInside(root, abs)) {
      errors.push(`\`skills\` path "${rel}" resolves outside the plugin root`);
      continue;
    }
    const exists = existsSync(abs);
    if (skillsDeclared && !exists) {
      errors.push(`declared \`skills\` path "${rel}" does not exist`);
      continue;
    }
    if (exists && statSync(abs).isDirectory()) {
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const skillDir = path.join(abs, entry.name);
        if (!existsSync(path.join(skillDir, "SKILL.md"))) {
          warnings.push(`skills/${entry.name} has no SKILL.md — it bundles no skill`);
          continue;
        }
        errors.push(...checkBundledSkill(skillDir));
      }
    }
  }
  for (const [key, def] of [["mcpServers", "./.mcp.json"], ["apps", "./.app.json"]]) {
    const rel = typeof man[key] === "string" ? man[key] : def;
    const abs = path.resolve(root, rel);
    if (!isInside(root, abs)) errors.push(`\`${key}\` path "${rel}" resolves outside the plugin root`);
    else if (typeof man[key] === "string" && !existsSync(abs)) warnings.push(`\`${key}\` path "${rel}" does not exist yet`);
  }

  report(root, errors, warnings);
}

function report(root, errors, warnings) {
  console.log(`Validating plugin: ${root}`);
  for (const w of warnings) console.log(`  WARN  ${w}`);
  for (const e of errors) console.log(`  ERROR ${e}`);
  if (errors.length > 0) {
    console.log(`FAIL — ${errors.length} error(s); the loader would reject this plugin`);
    process.exit(1);
  }
  console.log("PASS — the loader will accept this plugin");
  process.exit(0);
}

main();
