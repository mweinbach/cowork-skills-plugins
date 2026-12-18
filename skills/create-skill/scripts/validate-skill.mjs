#!/usr/bin/env node
/**
 * validate-skill.mjs — check that a directory is a valid Cowork skill.
 *
 * Reproduces the rules Cowork's Rust skill loader enforces (serde-saphyr YAML frontmatter):
 * the frontmatter must parse as a YAML mapping; `name` is kebab-case, 1–64 chars, and equals the
 * directory name; `description` is 1–1024 chars; optional `metadata` is a string→string map;
 * optional `compatibility` is 1–500 chars. See ../references/schema.md for the full rule set.
 *
 * Standalone: no dependencies; runs under `node` (including the Cowork-managed runtime) or `bun`.
 *
 * Usage:  node validate-skill.mjs <skill-directory>
 * Exit:   0 = valid, 1 = invalid, 2 = usage/IO error.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FRONTMATTER_RE = /^\uFEFF?---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/;
// Keys the loader recognizes. Any others are kept but ignored — warn so typos surface.
const KNOWN_KEYS = [
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
  "triggers",
];

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function charCount(s) {
  return [...s].length;
}

// --- Zero-dependency YAML 1.2 frontmatter parser (mappings, sequences, scalars, flow, blocks) ---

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
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "[" || ch === "{") {
      depth++;
    } else if ((ch === "]" || ch === "}") && depth > 0) {
      depth--;
    } else if (ch === "#" && depth === 0 && (i === 0 || /\s/.test(raw[i - 1]))) {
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
      if (ch === "\\") {
        i++;
        continue;
      }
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
      if (ch === "\\") {
        i++;
        continue;
      }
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
    throw new Error(
      `line ${lineNo}: unquoted ': ' inside scalar value — quote the string or use a block scalar`,
    );
  }
  if (trimmed === "null" || trimmed === "Null" || trimmed === "NULL" || trimmed === "~") return null;
  if (trimmed === "true" || trimmed === "True" || trimmed === "TRUE") return true;
  if (trimmed === "false" || trimmed === "False" || trimmed === "FALSE") return false;
  if (/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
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
      else if (!/\s/.test(ch)) {
        throw new Error(`line ${lineNo}: invalid block scalar header "${header}"`);
      }
    }
    const collected = [];
    let contentIndent = explicitIndent > 0 ? parentIndent + explicitIndent : -1;
    while (idx < lines.length) {
      const rawLine = lines[idx];
      if (rawLine.trim() === "") {
        collected.push("");
        idx++;
        continue;
      }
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
        if (i === 0) {
          text = cur;
        } else if (cur === "") {
          text += "\n";
        } else if (prev === "" || /^\s/.test(cur) || /^\s/.test(prev)) {
          text += `\n${cur}`;
        } else {
          text += ` ${cur}`;
        }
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
        if (idx >= lines.length) {
          arr.push(null);
          continue;
        }
        const nextIndent = measureIndent(lines[idx], idx + 1);
        if (nextIndent > seqIndent) arr.push(parseNode(nextIndent));
        else arr.push(null);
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
      const rawKey = content.slice(0, colonIdx).trim();
      const key = parseQuotedKeyOrScalar(rawKey, lineNo, { allowPlainColon: true });
      if (typeof key !== "string" || key.length === 0) {
        throw new Error(`line ${lineNo}: mapping key must be a non-empty string`);
      }
      if (Object.hasOwn(obj, key)) throw new Error(`line ${lineNo}: duplicate key "${key}"`);
      const rest = stripInlineComment(content.slice(colonIdx + 1)).trim();
      idx++;
      if (rest === "") {
        skipIgnored();
        if (idx >= lines.length) {
          obj[key] = null;
          continue;
        }
        const nextLine = lines[idx];
        const nextIndent = measureIndent(nextLine, idx + 1);
        const nextContent = nextLine.slice(nextIndent);
        if (nextIndent > mapIndent) {
          obj[key] = parseNode(nextIndent);
        } else if (nextIndent === mapIndent && (nextContent === "-" || nextContent.startsWith("- "))) {
          // YAML allows a block sequence aligned with its parent mapping key.
          obj[key] = parseBlockSequence(nextIndent);
        } else {
          obj[key] = null;
        }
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
  const rootIndent = measureIndent(lines[idx], idx + 1);
  const value = parseNode(rootIndent);
  skipIgnored();
  if (idx < lines.length) throw new Error(`line ${idx + 1}: unexpected trailing content`);
  return value;
}

/** Validate one skill directory. Returns {errors, warnings, name}. Pure — callers print. */
export function validateSkillDir(dir) {
  const errors = [];
  const warnings = [];
  const dirName = path.basename(dir);

  let st;
  try {
    st = statSync(dir);
  } catch {
    return { errors: [`directory not found: ${dir}`], warnings };
  }
  if (!st.isDirectory()) return { errors: [`not a directory: ${dir}`], warnings };

  const skillMd = path.join(dir, "SKILL.md");
  let raw;
  try {
    raw = readFileSync(skillMd, "utf8");
  } catch {
    return { errors: [`missing SKILL.md (expected ${skillMd})`], warnings };
  }

  const match = raw.match(FRONTMATTER_RE);
  if (!match) {
    errors.push("no YAML frontmatter — file must start with a `---` fenced block");
    return { errors, warnings };
  }

  let fm;
  try {
    fm = parseYamlFrontmatter(match[1] ?? "");
  } catch (e) {
    errors.push(`frontmatter is not valid YAML: ${e instanceof Error ? e.message : String(e)}`);
    return { errors, warnings };
  }
  if (!isPlainObject(fm)) {
    errors.push("frontmatter must be a YAML mapping (key: value pairs)");
    return { errors, warnings };
  }

  // name (required)
  const name = fm.name;
  if (typeof name !== "string") {
    errors.push("`name` is required and must be a string");
  } else {
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > 64) {
      errors.push(`\`name\` must be 1–64 chars (got ${trimmed.length})`);
    }
    if (!NAME_RE.test(trimmed)) {
      errors.push(`\`name\` "${trimmed}" must match ${NAME_RE} (lowercase, hyphen-separated)`);
    }
    if (trimmed !== dirName) {
      errors.push(`\`name\` "${trimmed}" must equal the directory name "${dirName}"`);
    }
  }

  // description (required)
  const description = fm.description;
  if (typeof description !== "string") {
    errors.push("`description` is required and must be a string");
  } else {
    const len = charCount(description.trim());
    if (len < 1 || len > 1024) errors.push(`\`description\` must be 1–1024 chars (got ${len})`);
  }

  // license (optional)
  if ("license" in fm && fm.license !== undefined) {
    if (typeof fm.license !== "string" || fm.license.trim().length < 1) {
      errors.push("`license`, if present, must be a non-empty string");
    }
  }

  // compatibility (optional, <=500)
  if ("compatibility" in fm && fm.compatibility !== undefined) {
    if (typeof fm.compatibility !== "string") {
      errors.push("`compatibility`, if present, must be a string");
    } else {
      const len = charCount(fm.compatibility.trim());
      if (len < 1 || len > 500) errors.push(`\`compatibility\` must be 1–500 chars (got ${len})`);
    }
  }

  // metadata (optional, Record<string,string>)
  if ("metadata" in fm && fm.metadata !== undefined) {
    if (!isPlainObject(fm.metadata)) {
      errors.push("`metadata`, if present, must be a mapping of string → string");
    } else {
      for (const [k, v] of Object.entries(fm.metadata)) {
        if (typeof v !== "string") {
          errors.push(`\`metadata.${k}\` must be a string (got ${v === null ? "null" : typeof v}); quote it if numeric or boolean`);
        }
      }
    }
  }

  // allowed-tools (optional)
  if ("allowed-tools" in fm && fm["allowed-tools"] !== undefined) {
    if (typeof fm["allowed-tools"] !== "string" || fm["allowed-tools"].trim().length < 1) {
      errors.push("`allowed-tools`, if present, must be a non-empty string");
    }
  }

  // triggers shape (non-fatal — loader falls back if omitted/invalid)
  const triggers = fm.triggers ?? (isPlainObject(fm.metadata) ? fm.metadata.triggers : undefined);
  if (triggers !== undefined) {
    const validString = typeof triggers === "string";
    const validArray = Array.isArray(triggers) && triggers.every((t) => typeof t === "string");
    if (!validString && !validArray) {
      warnings.push("`triggers` should be a comma-separated string or an array of strings; it may be ignored");
    }
  }

  for (const key of Object.keys(fm)) {
    if (!KNOWN_KEYS.includes(key)) warnings.push(`unrecognized key "${key}" — ignored by the loader`);
  }

  return { errors, warnings, name: typeof name === "string" ? name.trim() : undefined };
}

function main() {
  const target = process.argv[2];
  if (!target || target === "--help" || target === "-h") {
    console[target ? "log" : "error"]("usage: node validate-skill.mjs <skill-directory>");
    process.exit(target ? 0 : 2);
  }
  const dir = path.resolve(target);
  const { errors, warnings, name } = validateSkillDir(dir);

  console.log(`Validating skill: ${dir}`);
  for (const w of warnings) console.log(`  WARN  ${w}`);
  for (const e of errors) console.log(`  ERROR ${e}`);

  if (errors.length > 0) {
    console.log(`FAIL — ${errors.length} error(s); the loader would reject this skill`);
    process.exit(1);
  }
  console.log(`PASS — "${name}" will be accepted by the loader`);
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
