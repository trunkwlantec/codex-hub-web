import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import {
  mkdir,
  writeFile,
  unlink,
  realpath,
  stat,
  open,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { fileTypeFromBuffer } from "file-type";
import { db, dataDir, problem, uuid } from "./store.ts";

export const fileLimit = 20 * 1024 * 1024;
const images = new Set(["jpg", "jpeg", "png", "gif", "webp"]);
const textFiles = new Set(["md", "markdown", "txt", "html"]);
const formats = new Set([
  ...images,
  ...textFiles,
  "doc",
  "docx",
  "xlsx",
  "pdf",
  "zip",
]);
const uploadFooter =
  "\n\n附带的本机文件（请按需读取，图片可用 view_image）：\n";

function previewRoot(file: string) {
  const name = path.basename(file);
  const clipboard = /^codex-clipboard-([\da-f-]+)\.png$/i.exec(name);
  if (clipboard && uuid(clipboard[1]) && path.relative(tmpdir(), file) === name)
    return tmpdir();
  const root = path.join(dataDir, "uploads");
  if (
    uuid(path.parse(name).name) &&
    images.has(path.extname(name).slice(1)) &&
    path.relative(root, file) === name
  )
    return root;
}

function previewRef(thread: string, file: string, name: string) {
  if (!path.isAbsolute(file) || !previewRoot(file)) return { name };
  const id = createHash("sha256")
    .update(thread + "\0preview\0" + file)
    .digest("hex");
  db.prepare("INSERT OR IGNORE INTO previews VALUES (?,?)").run(id, file);
  db.prepare("INSERT OR IGNORE INTO preview_threads VALUES (?,?)").run(id, thread);
  return { name, preview: "/api/previews/" + id };
}

export function messageAttachments(
  thread: string,
  raw: string,
  content: Record<string, any>[],
) {
  const attachments = new Map<string, { name: string; preview?: string }>();
  let text = raw;
  // Extract the request only from the desktop's file-envelope format.
  const envelope =
    /^\s*# Files mentioned by the user:\r?\n([\s\S]*?)\r?\n## My request:\r?\n([\s\S]*)$/.exec(
      text,
    );
  if (envelope) {
    for (const m of envelope[1].matchAll(/^## (.+?): (.+)$/gm)) {
      const name = path.win32.basename(m[1]);
      attachments.set(path.win32.normalize(m[2].trim()), { name });
    }
    text = envelope[2].trimEnd();
  }
  for (const part of content) {
    if (part.type === "localImage" && typeof part.path === "string") {
      const name = path.win32.basename(part.path);
      attachments.set(
        path.win32.normalize(part.path),
        previewRef(thread, part.path, name),
      );
    }
  }
  const split = text.lastIndexOf(uploadFooter);
  if (split !== -1) {
    try {
      const files = JSON.parse(text.slice(split + uploadFooter.length));
      if (
        Array.isArray(files) &&
        files.length &&
        files.length <= 6 &&
        files.every(
          (f) =>
            typeof f?.path === "string" &&
            typeof f?.name === "string" &&
            db
              .prepare(
                "SELECT 1 FROM uploads WHERE file=? AND name=? AND used IS NOT NULL",
              )
              .get(f.path, f.name),
        )
      ) {
        for (const f of files)
          attachments.set(f.path, previewRef(thread, f.path, f.name));
        text = text.slice(0, split);
      }
    } catch {
      /* An ordinary message can also contain the footer as text. */
    }
  }
  return {
    ...(text !== raw ? { displayText: text } : {}),
    ...(attachments.size ? { attachments: [...attachments.values()] } : {}),
  };
}

export async function imagePreview(id: string, thread?: string) {
  const output = db.prepare("SELECT * FROM output_previews WHERE id=?").get(id);
  const unavailable = () => problem("图片预览不可用", 404);
  if (output && thread !== undefined && output.thread !== thread) throw unavailable();
  const file = output?.file ?? (thread === undefined
    ? db.prepare("SELECT file FROM previews WHERE id=?").get(id)
    : db.prepare("SELECT file FROM previews JOIN preview_threads USING(id) WHERE id=? AND thread=?").get(id, thread))?.file;
  if (typeof file !== "string") throw unavailable();
  let canonical: string;
  if (output) {
    canonical = await outputImagePath(String(output.thread), String(output.root), file, true).catch(() => {
      throw unavailable();
    });
  } else {
    const root = previewRoot(file);
    if (!root) throw unavailable();
    canonical = await realpath(file).catch(() => "");
    if (!canonical || path.relative(await realpath(root), canonical) !== path.basename(file))
      throw unavailable();
  }
  const expected = await stat(canonical).catch(() => {
    throw unavailable();
  });
  const handle = await open(canonical, "r").catch(() => {
    throw unavailable();
  });
  try {
    const info = await handle.stat();
    if (
      info.ino !== expected.ino ||
      info.dev !== expected.dev ||
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size < 1 ||
      info.size > fileLimit
    )
      throw unavailable();
    const header = Buffer.alloc(Math.min(4096, info.size));
    await handle.read(header, 0, header.length, 0);
    const kind = await fileTypeFromBuffer(header).catch(() => undefined);
    if (!kind || !images.has(kind.ext)) throw unavailable();
    return {
      mime: kind.mime,
      stream: handle.createReadStream({ start: 0, end: info.size - 1 }),
    };
  } catch (e) {
    await handle.close();
    throw e;
  }
}
export async function upload(name: string, bytes: Buffer, scope?: string) {
  const ext = path.extname(name).slice(1).toLowerCase();
  if (
    path.win32.basename(name) !== name ||
    name.length > 180 ||
    /[\x00-\x1f<>:"|?*]/.test(name) ||
    !formats.has(ext)
  )
    throw problem("不支持此文件类型或名称");
  if (!bytes.length || bytes.length > fileLimit)
    throw problem("文件大小须在 1 字节至 20 MB 之间", 413);
  if (textFiles.has(ext)) {
    if (bytes.includes(0)) throw problem("文本文件包含二进制内容");
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw problem("请使用 UTF-8 文本");
    }
  } else {
    const kind = await fileTypeFromBuffer(bytes).catch(() => undefined);
    const expected = ext === "jpeg" ? "jpg" : ext === "doc" ? "cfb" : ext;
    if (!kind || kind.ext !== expected) throw problem("文件内容与扩展名不符");
  }
  const id = randomUUID(),
    dir = path.join(dataDir, "uploads");
  const file = path.join(dir, id + "." + ext);
  await mkdir(dir, { recursive: true });
  await writeFile(file, bytes, { flag: "wx" });
  try {
    db.exec("BEGIN IMMEDIATE");
    db.prepare("INSERT INTO uploads VALUES (?,?,?,NULL,?)").run(
      id,
      name,
      file,
      Date.now(),
    );
    if (scope) db.prepare("INSERT INTO collaboration_uploads VALUES (?,?)").run(id, scope);
    db.exec("COMMIT");
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    await unlink(file);
    throw e;
  }
  return { id, name };
}
export function attachmentPrompt(
  ids: unknown,
  requestId: string,
  prompt: string,
  scope?: string,
  readableFiles?: string[],
) {
  const files = resolveUploads(ids, requestId, scope);
  for (const file of files) readableFiles?.push(file.path);
  return files.length ? prompt + uploadFooter + JSON.stringify(files) : prompt;
}

export function resolveUploads(ids: unknown, requestId: string, scope?: string) {
  if (ids === undefined) return [];
  if (
    !Array.isArray(ids) ||
    ids.length > 6 ||
    !ids.every(uuid) ||
    new Set(ids).size !== ids.length
  )
    throw problem("每条消息最多附带 6 个文件");
  return ids.map((id) => {
    const row = db.prepare(`SELECT u.*, c.scope FROM uploads u
      LEFT JOIN collaboration_uploads c ON c.id=u.id WHERE u.id=?`).get(id);
    if (!row || (row.scope ?? undefined) !== scope || (row.used && row.used !== requestId))
      throw problem("附件失效或已用于其他消息");
    return { name: String(row.name), path: String(row.file) };
  });
}
export async function cleanUploads() {
  const rows = db
    .prepare("SELECT id,file FROM uploads WHERE used IS NULL AND created < ?")
    .all(Date.now() - 86400000);
  for (const r of rows)
    if (
      db.prepare("DELETE FROM uploads WHERE id=? AND used IS NULL").run(r.id)
        .changes
    )
      await unlink(String(r.file)).catch(() => {});
}
const sensitive =
  /(?:^|[\\/])(?:\.git|\.codex|\.ssh|\.aws|\.azure|\.gnupg|node_modules|\.env(?:\.[^\\/]*)?|credentials?(?:\.[^\\/]*)?|auth\.json|id_(?:rsa|ed25519)|\.npmrc)(?:$|[\\/])|\.(?:key|pem|pfx|p12|kdbx|exe)$/i;
function inside(root: string, file: string) {
  const rel = path.relative(root, file);
  return (
    !!rel &&
    !path.isAbsolute(rel) &&
    rel !== ".." &&
    !rel.startsWith(".." + path.sep)
  );
}
// Historical edit previews use only the recorded text, with no filesystem reads.
export function previewableEditPath(root: string, file: string) {
  if (
    !root ||
    !file ||
    !path.isAbsolute(root) ||
    /^(?:\\\\|\/\/)/.test(file) ||
    file.replace(/^[a-z]:[\\/]/i, "").includes(":")
  )
    return false;
  const resolved = path.resolve(root, file);
  return (
    inside(root, resolved) &&
    !sensitive.test(resolved) &&
    !inside(dataDir, resolved)
  );
}
async function checked(root: string, file: string) {
  if (
    !path.isAbsolute(root) ||
    /^(?:\\\\|\/\/)/.test(root) ||
    /^(?:\\\\|\/\/)/.test(file) ||
    file.replace(/^[A-Za-z]:/, "").includes(":")
  )
    throw problem("无效文件路径", 403);
  const resolved = path.resolve(root, file);
  if (!inside(root, resolved) || sensitive.test(resolved))
    throw problem("文件超出可下载范围", 403);
  const [rootReal, actual, dataReal] = await Promise.all([
    realpath(root),
    realpath(resolved),
    realpath(dataDir),
  ]);
  if (
    !inside(rootReal, actual) ||
    inside(dataReal, actual) ||
    sensitive.test(actual)
  )
    throw problem("文件超出可下载范围", 403);
  const info = await stat(actual);
  if (!info.isFile() || info.nlink > 1 || info.size > 100 * 1024 * 1024)
    throw problem("文件不可下载", 403);
  return { actual, info };
}
// Codex Desktop puts screenshots outside the project. Only allow this thread's
// dated visualization folder, and verify the same boundary again at read time.
async function outputImagePath(thread: string, root: string, file: string, stored = false) {
  if (!images.has(path.extname(file).slice(1).toLowerCase()) ||
      /^(?:\\\\|\/\/)/.test(file) || file.replace(/^[a-z]:[\\/]/i, "").includes(":"))
    throw problem("图片预览不可用", 404);
  // Stored previews use canonical paths. Resolve the Windows short-name roots
  // again at read time so comparisons still enforce the original boundaries.
  const profile = path.resolve(process.env.CODEX_HOME || path.join(homedir(), ".codex"));
  const home = stored ? await realpath(profile).catch(() => profile) : profile;
  const relative = path.relative(home, file);
  const parts = relative.split(path.sep);
  if (uuid(thread) && parts[0] === "visualizations" && parts[4] === thread &&
      parts.length === 6 && /^\d{4}\/\d{2}\/\d{2}$/.test(parts.slice(1, 4).join("/")) &&
      !sensitive.test(parts[5])) {
    const [base, actual] = await Promise.all([realpath(home), realpath(file)]);
    if (path.relative(base, actual) !== relative) throw problem("图片预览不可用", 404);
    return actual;
  }
  if (inside(home, file)) throw problem("图片预览不可用", 404);
  return (await checked(stored && root ? await realpath(root) : root, file)).actual;
}

export async function outputs(thread: string, root: string, text: string) {
  const files: { id: string; name: string; imageOffset?: number }[] = [];
  for (const match of text.matchAll(
    /!?\[[^\]\n]*\]\(\s*(?:<([^>]+)>|([^\n)]*))\s*\)/g,
  )) {
    try {
      let file = decodeURIComponent((match[1] || match[2]).trim());
      if (/^file:/i.test(file)) file = fileURLToPath(file);
      if (!file || /^[a-z]{2,}:/i.test(file) || file.startsWith("#")) continue;
      if (match[0].startsWith("!") && images.has(path.extname(file).slice(1).toLowerCase())) {
        if (/^(?:\\\\|\/\/)/.test(file) || file.replace(/^[a-z]:[\\/]/i, "").includes(":") ||
            (!path.isAbsolute(file) && (!root || !path.isAbsolute(root)))) continue;
        const actual = await outputImagePath(thread, root, path.resolve(root || "", file));
        const id = createHash("sha256").update(thread + "\0output-image\0" + actual).digest("hex");
        db.prepare("INSERT OR IGNORE INTO output_previews VALUES (?,?,?,?)").run(id, thread, root || "", actual);
        // Match the exact Markdown occurrence, even when two images have the same name.
        files.push({ id, name: path.basename(actual), imageOffset: match.index });
        continue;
      }
      const { actual } = await checked(root, file);
      const id = createHash("sha256")
        .update(thread + "\0" + actual)
        .digest("hex");
      db.prepare("INSERT OR IGNORE INTO downloads VALUES (?,?,?,?)").run(
        id,
        thread,
        root,
        actual,
      );
      if (!files.some((f) => f.id === id))
        files.push({ id, name: path.basename(actual) });
    } catch {
      /* Links to code locations and external URLs remain ordinary message text. */
    }
  }
  return files;
}
export async function download(id: string, thread?: string) {
  const row = thread === undefined ? db.prepare("SELECT * FROM downloads WHERE id=?").get(id)
    : db.prepare("SELECT * FROM downloads WHERE id=? AND thread=?").get(id, thread);
  if (!row) throw problem("文件不存在", 404);
  // outputs() stores the canonical file path. Re-resolve its original workspace too
  // so that a Windows 8.3 alias (or a symlink) uses the same path for both checks.
  const root = await realpath(String(row.root));
  const { actual, info } = await checked(root, String(row.file));
  const handle = await open(actual, "r");
  try {
    const current = await handle.stat();
    if (
      !current.isFile() ||
      current.ino !== info.ino ||
      current.dev !== info.dev ||
      current.nlink > 1 ||
      current.size > 100 * 1024 * 1024
    )
      throw problem("文件已变更", 409);
    return { name: path.basename(actual), stream: handle.createReadStream() };
  } catch (e) {
    await handle.close();
    throw e;
  }
}
