import { createRequire } from "node:module";

export const clientVersion: string = createRequire(import.meta.url)("../package.json").version;

export const windowsPackage = "codex-hub-client-windows-" + clientVersion + ".zip";
