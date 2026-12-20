import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync, lstatSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

function atomic(file, content) {
  const tmp = file + "." + randomUUID() + ".tmp";
  writeFileSync(tmp, content, {flag:"wx", mode:0o600});
  renameSync(tmp, file);
}

function configure(action) {
  if (!["Enable","Disable"].includes(action)) throw Error("Unknown action");
  const enable = action === "Enable";
  const root = resolve(process.env.CODEX_WEB_DATA);
  const dir = join(root,"web-approval");
  const marker = join(dir,"enabled.json");
  const home = process.env.CODEX_HOME || join(homedir(),".codex");
  const file = join(home,"hooks.json");
  const read = path => readFileSync(path,"utf8").replace(/^\uFEFF/,"");
  const prev = existsSync(marker) ? JSON.parse(read(marker)) : null;
  if (!enable && !prev) return;
  if (prev && prev.file !== file) throw Error("CODEX_HOME changed. Restore the original location first.");
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw Error("Cannot edit a linked hooks.json");
  const original = existsSync(file) ? read(file) : null;
  const doc = original === null ? {} : JSON.parse(original);
  const object = v => v && typeof v === "object" && !Array.isArray(v);
  if (!object(doc) || ("hooks" in doc && !object(doc.hooks))) throw Error("Invalid hooks.json");
  const hooks = doc.hooks ??= {};
  const existing = hooks.PermissionRequest ?? [];
  if (!Array.isArray(existing)) throw Error("Invalid PermissionRequest configuration");
  const entries = existing.filter(entry => !prev || JSON.stringify(entry) !== JSON.stringify(prev.entry));
  let binding;
  if (enable) {
    const {id,origin} = JSON.parse(read(join(root,"device.json")));
    if (!id || new URL(origin).protocol !== "https:") throw Error("An HTTPS binding is required.");
    const code = readFileSync(new URL("./permission-hook.mjs", import.meta.url));
    const helper = "permission-" + createHash("sha256").update(code).digest("hex").slice(0,16) + ".mjs";
    const script = join(dir,helper);
    const shell = join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
    if (!/^[A-Za-z]:\\[\w.\\-]+$/.test(shell) || /['"$%!^&\x00-\x1f]/.test(script+process.execPath))
      throw Error("Unsupported path for Windows hook");
    // Keep the command free of nested double quotes. Windows can quote the entire
    // cmd /C argument, which otherwise turns the PowerShell invocation into a string.
    const command = shell + " -NoLogo -NonInteractive -NoProfile -Command . '" + process.execPath + "' '" + script + "'";
    const entry = {matcher:"^(Bash|apply_patch)$", hooks:[{type:"command",command,timeout:100,statusMessage:"Codex Hub · Web approval"}]};
    atomic(script, code);
    entries.push(entry);
    binding = {device:id, origin, helper, file, entry};
  }
  if (entries.length) hooks.PermissionRequest = entries;
  else delete hooks.PermissionRequest;
  mkdirSync(home,{recursive:true});
  if (original !== null && !existsSync(file+".before-codex-hub")) {
    writeFileSync(file+".before-codex-hub", original, {flag:"wx",mode:0o600});
  }
  if ((existsSync(file) ? read(file) : null) !== original) throw Error("hooks.json changed. Retry.");
  if (!enable) unlinkSync(marker);
  atomic(file, JSON.stringify(doc,null,2)+"\n");
  if (enable) atomic(marker, JSON.stringify(binding));
}
try {
  configure(process.argv[2]);
  console.log("{}");
} catch (err) {
  console.error(err instanceof SyntaxError ? "Invalid JSON. Check hooks.json and the client binding." : err.message);
  process.exitCode = 1;
}
