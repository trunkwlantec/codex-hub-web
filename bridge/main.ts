import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { clientVersion } from "../shared/client-packages.ts";

if (process.platform !== "win32") throw Error("接入端仅支持 Windows。");
process.title = "Codex Hub Client · 接入服务";
console.log("Codex Hub Client · 接入服务 " + clientVersion);
console.log("正在连接本机 Codex。双击 Codex Hub Client.exe 可以查看状态。");

const dataRoot = join(process.env.LOCALAPPDATA || homedir(), "AIHubWebOSS");
const base = resolve(process.env.CODEX_WEB_DATA || dataRoot);
process.env.CODEX_WEB_DATA = base;
if (!existsSync(join(process.env.CODEX_WEB_DATA, "device.json")))
  throw Error("请先运行接入程序绑定此 Codex");
process.env.CODEX_WEB_WORKSPACE = resolve(process.env.CODEX_WEB_WORKSPACE || join(homedir(), "CodexProjects"));
mkdirSync(process.env.CODEX_WEB_WORKSPACE, { recursive: true });
process.env.CODEX_WEB_CONNECTOR = "1";
await import("../server/index.ts");
