import { readdir, readFile, mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { updateModules, maxUpdateSize } from "../shared/client-update.ts";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { windowsPackage as filename, clientVersion } from "../shared/client-packages.ts";
import { gatewayOrigin } from "../shared/link.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const portalOrigin = process.env.PORTAL_ORIGIN ? gatewayOrigin(process.env.PORTAL_ORIGIN) : "";
await mkdir(path.join(root, "release"), { recursive: true });
// Follow the lockfile so the offline package uses the same nested versions as npm ci.
const { packages } = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
const dependencies = new Set();
function collect(name, from = "") {
  let parent = from;
  let relative;
  while (!packages[relative = path.posix.join(parent, "node_modules", name)]) {
    if (!parent) throw Error("Missing runtime dependency: " + name);
    parent = path.posix.dirname(parent);
    if (parent === ".") parent = "";
  }
  if (dependencies.has(relative)) return;
  dependencies.add(relative);
  const pkg = packages[relative];
  for (const child of Object.keys(pkg.dependencies || {})) collect(child, relative);
  for (const peer of Object.keys(pkg.peerDependencies || {})) {
    if (!pkg.peerDependenciesMeta?.[peer]?.optional) collect(peer, relative);
  }
}
for (const name of ["fastify", "@fastify/static", "@fastify/multipart", "web-push", "ws", "diff", "file-type"]) collect(name);
const runtime = {};
async function windowsGui() {
  const temp = await mkdtemp(path.join(tmpdir(), "aihub-gui-"));
  const output = path.join(temp, "Codex Hub Client.exe");
  try {
    const win = process.platform === "win32";
    const compiler = win ? path.join(process.env.SystemRoot, "Microsoft.NET/Framework/v4.0.30319/csc.exe") : "mcs";
    const versionFile = path.join(temp, "Version.cs");
    if (!/^\d+\.\d+\.\d+$/.test(clientVersion)) throw Error("Expected major.minor.patch");
    await writeFile(versionFile, [
      '[assembly: System.Reflection.AssemblyProduct("Codex Hub Client")]',
      '[assembly: System.Reflection.AssemblyVersion("' + clientVersion + '.0")]',
      '[assembly: System.Reflection.AssemblyFileVersion("' + clientVersion + '.0")]',
      '[assembly: System.Reflection.AssemblyInformationalVersion("' + clientVersion + '")]'
    ].join("\n"));
    // Embed the same PNG as the file icon and the WinForms logo.
    const iconPath = path.join(temp, "client.ico");
    const logo = await readFile(path.join(root, "client/windows/icons/codex.png"));
    const header = Buffer.alloc(22);
    header.writeUInt16LE(1, 2); // ICO
    header.writeUInt16LE(1, 4); // one PNG entry
    header[6] = logo.readUInt32BE(16);
    header[7] = logo.readUInt32BE(20);
    header.writeUInt16LE(1, 10);
    header.writeUInt16LE(32, 12);
    header.writeUInt32LE(logo.length, 14);
    header.writeUInt32LE(header.length, 18);
    await writeFile(iconPath, Buffer.concat([header, logo]));
    const flags = ["target:winexe", "win32icon:" + iconPath, "optimize+", "out:" + output,
      "resource:" + path.join(root, "client/windows/icons/codex.png") + ",codex.png",
      ...["System.Windows.Forms", "System.Drawing", "System.Web.Extensions"].map(lib => "reference:" + lib + ".dll")];
    execFileSync(compiler, [...(win ? ["/nologo", "/utf8output", "/codepage:65001"] : []),
      ...flags.map(f => (win ? "/" : "-") + f), versionFile, path.join(root, "client/windows/Language.cs"), path.join(root, "client/windows/Connector.cs")],
      { windowsHide: true, stdio: "inherit" });
    return await readFile(output);
  } finally { await rm(temp, { recursive: true, force: true }); }
}
async function copyRuntime(dir) {
  for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
    const relative = dir + "/" + entry.name;
    if (entry.isDirectory()) {
      if (!/^(node_modules|tests?|fixtures?|examples?|bench(?:marks)?|docs?|coverage|\.github|testdata)$/i.test(entry.name)) await copyRuntime(relative);
    } else if (entry.isFile() && (/\.(?:js|cjs|mjs|json|wasm)$/i.test(entry.name) || /^(?:license|licence|notice)(?:\.|$)/i.test(entry.name))) {
      runtime["app/" + relative] = await readFile(path.join(root, relative));
    }
  }
}
for (const dir of dependencies) await copyRuntime(dir);
const files = { ...runtime };
async function include(src, dst, kind) {
  let bytes = await readFile(path.join(root, src));
  if (kind === "ps") bytes = Buffer.from("\uFEFF" + bytes.toString().replace(/^\uFEFF/, ""));
  files[dst] = bytes;
}
const app = "app/";
files[app + "portal-origin.txt"] = Buffer.from(portalOrigin + "\n");
await include("scripts/workbench-state.mjs", app + "scripts/workbench-state.mjs");
await include("client/windows/README.md", "README.md");
for (const name of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) await include(name, name);
files[app+"package.json"] = Buffer.from(JSON.stringify({private:true,type:"module",version:clientVersion}));
for (const f of [...(await readdir(path.join(root,"shared"))).filter(f=>f.endsWith(".ts")).map(f=>"shared/"+f), "bridge/connection.ts", "bridge/main.ts", "bridge/stdio.ts", "bridge/shared-server.ts", "bridge/pipe.ts", "bridge/turn-error.ts", "bridge/approval.ts",
  ...(await readdir(path.join(root, "server"))).filter(f => f.endsWith(".ts")).map(f => "server/" + f)])
  await include(f, app + f);
files["Codex Hub Client.exe"] = await windowsGui();
await include("client/windows/client-ui.ps1", app + "scripts/client-ui.ps1", "ps");
await include("scripts/approvals.ps1", app + "scripts/approvals.ps1", "ps");
await include("scripts/approval-config.mjs", app + "scripts/approval-config.mjs");
await include("scripts/permission-hook.mjs", app + "scripts/permission-hook.mjs");
await include("scripts/connect.ps1", app + "scripts/connect.ps1", "ps");
const output = path.join(root, "release", filename);
// Signing is opt-in for a single HTTPS origin. Generic builds have no trust anchor.
await rm(output + ".update", {force:true});
if (process.env.CODEX_HUB_SIGNING_KEY) {
  if (!portalOrigin.startsWith("https://")) throw Error("Signed updates require an HTTPS PORTAL_ORIGIN");
  const key = createPrivateKey(await readFile(process.env.CODEX_HUB_SIGNING_KEY));
  if (key.asymmetricKeyType !== "ed25519") throw Error("Expected Ed25519 signing key");
  const publicKey = createPublicKey(key).export({type:"spki", format:"pem"});
  const modules = Object.fromEntries(updateModules.map(name =>
    [name, files["app/server/" + name + ".ts"].toString("utf8")]));
  // Hash the unchanged host, native UI sources and dependency contents, not the
  // EXE timestamp/version resource or the replaceable business modules.
  const hash = createHash("sha256");
  function fingerprint(name, bytes) {
    hash.update(name + "\0").update(createHash("sha256").update(bytes).digest());
  }
  for (const name of Object.keys(files).sort()) {
    if (name === "THIRD_PARTY_NOTICES.md" || name === "NOTICE" || name === "LICENSE" ||
        name === "Codex Hub Client.exe" || name === "README.md" || name === "app/package.json" ||
        updateModules.some(m => name === "app/server/" + m + ".ts")) continue;
    fingerprint(name, files[name]);
  }
  for (const name of ["Connector.cs","Language.cs","icons/codex.png"])
    fingerprint(name, await readFile(path.join(root, "client/windows", name)));
  const core = hash.digest("hex");
  files["app/update-trust.json"] = Buffer.from(JSON.stringify({ publicKey, core, origin: portalOrigin }));
  const payload = JSON.stringify({ version:clientVersion, core, origin:portalOrigin, modules });
  const signature = sign(null, Buffer.from(payload), key);
  if (!verify(null, Buffer.from(payload), publicKey, signature)) throw Error("Update key mismatch");
  const envelope = JSON.stringify({payload, signature:signature.toString("base64")});
  if (Buffer.byteLength(envelope) > maxUpdateSize) throw Error("Client update too large");
  await writeFile(output + ".update", envelope);
  console.log("Signed business update", clientVersion, core.slice(0,12));
} else console.warn("No release signing key. Full installer only, no hot update published.");
await writeFile(output, zipSync(files, { level: 9, mtime: new Date(2020, 0, 1) }));
console.log("release/" + filename);
