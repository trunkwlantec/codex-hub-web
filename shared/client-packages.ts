import { createRequire } from "node:module";

export const clientVersion: string = createRequire(import.meta.url)("../package.json").version;

export const windowsPackage = "ai-hub-client-windows-" + clientVersion + ".zip";
