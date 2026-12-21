export const codexApprovalCapability = "web_codex_approvals";

export type ApprovalDecision = "accept" | "decline" | "cancel";

export type ApprovalFile = { path: string; kind?: string; moveTo?: string; diff?: string };

export type CodexApproval = {
  token: string;
  kind: "command" | "network" | "files";
  reason?: string;
  command?: string;
  cwd?: string;
  network?: { host: string; protocol?: string; port?: number };
  files?: ApprovalFile[];
  grantRoot?: string;
  permissions?: string;
  canAllow: boolean;
  canDeny: boolean;
  canCancel?: boolean;
  submitted: boolean;
  expiresAt?: number;
};
