import path from "node:path";
import { diffArrays, parsePatch } from "diff";
import type { ChangedFile } from "../src/api.ts";

type Edit = {
  path: string;
  kind?: { type: string; move_path?: string };
  diff?: string | { text?: string; truncated?: boolean };
};
const linesOf = (text: string) => {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

// The pipe provides patches in edit order. Untouched lines can keep their
// identity without opening the working tree, which may have changed since.
function netLines(edits: Edit[]) {
  type Line = { text?: string };
  const before: Line[] = [];
  let after: Line[] = [],
    exactLength = false;
  function extend(end: number) {
    if (end > 100000 || end < 0 || (exactLength && end > after.length))
      return false;
    while (after.length < end) {
      const line: Line = {};
      before.push(line);
      after.push(line);
    }
    return true;
  }
  for (const edit of edits) {
    const patch = typeof edit.diff === "string" ? edit.diff : edit.diff?.text;
    if (
      typeof patch !== "string" ||
      (typeof edit.diff === "object" && edit.diff.truncated)
    )
      return;
    if (edit.kind?.type === "add") {
      if (after.length) return;
      after = linesOf(patch).map((text) => ({ text }));
      exactLength = true;
    } else if (edit.kind?.type === "delete") {
      const lines = linesOf(patch);
      if (!extend(lines.length) || after.length !== lines.length) return;
      for (const [i, text] of lines.entries()) {
        if (after[i].text !== undefined && after[i].text !== text) return;
        after[i].text = text;
      }
      after = [];
      exactLength = true;
    } else {
      const parsed = parsePatch(patch);
      if (parsed.length !== 1 || !parsed[0].hunks.length) return;
      let offset = 0;
      for (const h of parsed[0].hunks) {
        const start = h.oldStart - 1 + offset;
        if (
          start < 0 ||
          start !== h.newStart - 1 ||
          !extend(start + h.oldLines)
        )
          return;
        const replacement: Line[] = [];
        let pos = start;
        for (const line of h.lines) {
          const value = line.slice(1);
          if (line.startsWith("+")) replacement.push({ text: value });
          else if (line.startsWith(" ") || line.startsWith("-")) {
            const original = after[pos++];
            if (
              !original ||
              (original.text !== undefined && original.text !== value)
            )
              return;
            original.text = value;
            if (line.startsWith(" ")) replacement.push(original);
          }
        }
        after.splice(start, h.oldLines, ...replacement);
        offset += h.newLines - h.oldLines;
      }
    }
  }
  const token = (line: Line) => line.text ?? line;
  const changes = diffArrays(before.map(token), after.map(token), {
    timeout: 60,
  });
  if (!changes) return;
  return {
    added: changes.reduce((n, c) => n + (c.added ? c.count : 0), 0),
    removed: changes.reduce((n, c) => n + (c.removed ? c.count : 0), 0),
  };
}

export function summarizeEdits(edits: Edit[], cwd: string): ChangedFile[] {
  const groups = new Map<string, Edit[]>();
  const displayPath = (file: string) =>
    (cwd && path.win32.isAbsolute(file)
      ? path.win32.relative(cwd, file)
      : file
    ).replaceAll("\\", "/");
  for (const edit of edits) {
    const file = edit.kind?.move_path || edit.path;
    if (typeof file !== "string" || !file) continue;
    const name = displayPath(file);
    const previousName =
      typeof edit.path === "string" ? displayPath(edit.path) : name;
    const group = groups.get(previousName) || [];
    if (previousName !== name) groups.delete(previousName);
    group.push(edit);
    groups.set(name, group);
  }
  return [...groups].flatMap(([path, edits]) => {
    if (edits[0].kind?.type === "add" && edits.at(-1)?.kind?.type === "delete")
      return [];
    let counts;
    try {
      counts = netLines(edits);
    } catch {
      /* Unsupported patch format. */
    }
    if (
      counts &&
      !counts.added &&
      !counts.removed &&
      edits.every((e) => e.kind?.type === "update" && !e.kind.move_path)
    )
      return [];
    return [{ path, ...counts }];
  });
}
