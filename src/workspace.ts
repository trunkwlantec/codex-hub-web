import { tr } from "./i18n.ts";
import { createContext, useContext } from "react";
import { api } from "./api";
import type { ToolId } from "../shared/tools";

const local = { api, base: "/api/", prefix: "", device: "", get label() { return tr("本机"); } };
export const Workspace = createContext<typeof local & { grantId?: string; singleThread?: boolean; onConnectionChange?: (unstable: boolean) => void }>(local);
export const useWorkspace = () => useContext(Workspace);
export function workspaceIsActive(device: string, tool: ToolId, grantId?: string) {
  if (!device) return true;
  const params = new URLSearchParams(location.search);
  if ((params.get("tool") ?? "codex") !== tool) return false;
  return grantId ? params.get("sharedAgent") === device && (!params.has("grant") || params.get("grant") === grantId) :
    !params.has("sharedAgent") && params.get("device") === device;
}
export function forDevice(owner: string, id: string, label: string, tool: ToolId = "codex", grantId?: string) {
  const base = grantId ? "/api/shared-agents/" + encodeURIComponent(grantId) + "/workbench/" + tool + "/" :
    "/api/devices/" + encodeURIComponent(id) + "/tools/" + tool + "/";
  return {
    device: id,
    label,
    base,
    grantId,
    prefix: "portal:" + owner + ":" + (grantId ? "shared:" + grantId + ":" : id + ":") + (tool === "codex" ? "" : tool + ":"),
    api: <T = any>(url: string, body?: unknown, _base?: string, signal?: AbortSignal) => api<T>(url, body, base, signal),
  };
}
