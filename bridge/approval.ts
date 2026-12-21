import type { ApprovalFile, ApprovalDecision, CodexApproval } from "../shared/codex-approval.ts";

type Row = Record<string, any>;
type ItemPreview = { command?: string; cwd?: string; files?: ApprovalFile[] };
type ApprovalDetails = Omit<CodexApproval, "token" | "submitted">;

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() && value.length <= max ? value : undefined;

function files(changes: unknown): ApprovalFile[] | undefined {
  if (!Array.isArray(changes) || !changes.length || changes.length > 128) return;
  const result: ApprovalFile[] = [];
  let remaining = 160_000;
  for (const change of changes) {
    const path = text(change?.path, 4096);
    const destination = change?.kind?.movePath ?? change?.kind?.move_path;
    const moveTo = text(destination, 4096);
    if (!path || (destination != null && !moveTo)) return;
    const diff = text(change.diff, remaining);
    if (diff) remaining -= diff.length;
    result.push({ path, kind: text(change.kind?.type ?? change.kind, 30), moveTo, diff });
  }
  return result;
}

export function approvalItemPreview(item?: Row): ItemPreview | undefined {
  if (item?.type === "commandExecution") return { command: text(item.command, 32_768), cwd: text(item.cwd, 4096) };
  if (item?.type === "fileChange") return { files: files(item.changes) };
}

export function approvalDetails(method: unknown, params: Row, preview?: ItemPreview): ApprovalDetails | undefined {
  if (method !== "item/commandExecution/requestApproval" && method !== "item/fileChange/requestApproval") return;
  const additional = params.additionalPermissions;
  const permissions = additional == null ? undefined : text(JSON.stringify(additional, null, 2), 32_768);
  const allows = (value: ApprovalDecision) =>
    params.availableDecisions == null || (Array.isArray(params.availableDecisions) && params.availableDecisions.includes(value));
  const base = { reason: text(params.reason, 8192), permissions, canDeny: allows("decline"),
    ...(Array.isArray(params.availableDecisions) && allows("cancel") ? { canCancel: true } : {}) };
  const canAllow = allows("accept") && (additional == null || permissions !== undefined);
  if (method === "item/fileChange/requestApproval") {
    const affected = (params.changes == null ? preview?.files : files(params.changes));
    const grantRoot = text(params.grantRoot, 4096);
    return { ...base, kind: "files", files: affected, grantRoot,
      canAllow: canAllow && !!affected?.length && (params.grantRoot == null || !!grantRoot) };
  }
  if (params.networkApprovalContext != null) {
    const { host: target, protocol: transport, port: rawPort } = params.networkApprovalContext;
    const host = text(target, 512);
    const protocol = text(transport, 80);
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort as number : undefined;
    return { ...base, kind: "network", network: host ? { host, protocol, port } : undefined,
      canAllow: canAllow && !!host && (transport == null || !!protocol) && (rawPort == null || port !== undefined) };
  }
  const command = params.command == null ? preview?.command : text(params.command, 32_768);
  const cwd = params.cwd == null ? preview?.cwd : text(params.cwd, 4096);
  return { ...base, kind: "command", command, cwd, canAllow: canAllow && !!command && !!cwd };
}
