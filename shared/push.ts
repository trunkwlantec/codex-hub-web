export const pushLabels = {
  complete: "任务完成",
  input: "等待回答",
  approval: "等待审批",
  failed: "任务失败",
} as const;
export type PushKind = keyof typeof pushLabels;
export type PushSettings = Record<PushKind, boolean>;
export const pushKinds = Object.keys(pushLabels) as PushKind[];
export const defaultPush: PushSettings = { complete: true, input: true, approval: true, failed: true };
export interface PushInfo {
  publicKey: string;
  enabled: boolean;
  settings: PushSettings;
}
