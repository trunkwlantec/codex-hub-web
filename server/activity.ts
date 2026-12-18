type DesktopItem = Record<string, any>;

export const activityLabels: Record<string, string> = {
  commandExecution: "执行命令",
  fileChange: "编辑文件",
  webSearch: "搜索网页",
  mcpToolCall: "调用工具",
  dynamicToolCall: "调用工具",
  imageView: "查看图片",
  imageGeneration: "生成图片",
  collabAgentToolCall: "协作任务",
};

function shortTitle(value: unknown) {
  if (typeof value !== "string") return undefined;
  return value.replace(/\s+/g, " ").trim().slice(0, 96) || undefined;
}

export function commandTitle(raw: unknown) {
  if (typeof raw !== "string") return;
  // Recognize the invoked program, without displaying the shell or its arguments.
  const command = raw
    .trim()
    .replace(
      /^(?:"[^"\n]*[\\/](?:pwsh|powershell)(?:\.exe)?"|(?:pwsh|powershell)(?:\.exe)?)\s+-Command\s+['"]?/i,
      "",
    )
    .replace(/^(?:\$env:\w+\s*=\s*[^;\r\n]+;\s*)+/i, "");
  const script =
    /^(?:npm(?:\.cmd)?|pnpm|yarn)\s+(?:run\s+)?([\w:-]+)(?=[\s'"]|$)/i.exec(
      command,
    )?.[1];
  if (script === "test:ui" || /^(?:npx\s+)?playwright\s+test\b/i.test(command))
    return "Testing desktop UI flows";
  if (script === "build") return "构建项目";
  if (script === "test" || /^node\s+--test\b/i.test(command))
    return "运行自动化测试";
  if (script === "lint") return "检查代码规范";
  if (/^(?:npm(?:\.cmd)?|pnpm|yarn)\s+run\s+/i.test(command) && script)
    return "运行脚本 " + script;
  if (/^rg(?:\.exe)?\s/i.test(command)) return "搜索项目文件";
  if (/^Get-Content\s/i.test(command)) return "读取文件";
}

type Signal = {
  id: string;
  state: "goal" | "running" | "completed" | "failed" | "user" | "message";
  label?: string;
  specific?: boolean;
};

export function activitySignal(item: DesktopItem): Signal | undefined {
  const id = item.id;
  if (item.type === "userMessage") return { id, state: "user" };
  if (item.type === "agentMessage") return { id, state: "message" };
  if (!Object.hasOwn(activityLabels, item.type)) return;
  const args = item.arguments;
  if (
    item.type === "mcpToolCall" &&
    item.server === "codex_app" &&
    item.tool === "update_running_summary"
  ) {
    if (item.status === "failed" || !Array.isArray(args?.labels)) return;
    const [active, , subject] = args.labels.map(shortTitle);
    if (active)
      return {
        id,
        state: "goal",
        label: shortTitle(subject ? active + " " + subject : active),
      };
    return;
  }
  const state = item.status === "inProgress" ? "running" : item.status;
  if (state !== "running" && state !== "completed" && state !== "failed")
    return;
  const uiAction =
    item.type === "mcpToolCall" &&
    ["cua_repl", "node_repl"].includes(item.server) &&
    item.tool === "js";
  const title =
    shortTitle(item.displayTitle) ||
    (uiAction && shortTitle(args?.title)) ||
    (item.type === "commandExecution" && commandTitle(item.command));
  const toolName =
    item.type === "mcpToolCall" &&
    typeof item.tool === "string" &&
    /^[\w.-]{1,64}$/.test(item.tool)
      ? "调用 " + item.tool
      : undefined;
  return {
    id,
    state,
    label: title || toolName || activityLabels[item.type],
    specific: !!title || !!toolName || item.type !== "commandExecution",
  };
}

export function currentActivity(events: Signal[]) {
  let goal: string | undefined, lastStep: string | undefined;
  const running = new Map<string, string>();
  for (const event of events) {
    if (event.state === "user") {
      running.clear();
      goal = undefined;
      lastStep = undefined;
    } else if (event.state === "message") lastStep = undefined;
    else if (event.state === "goal") {
      goal = event.label;
      lastStep = undefined;
    } else if (event.label) {
      running.delete(event.id);
      if (event.state === "running")
        running.set(
          event.id,
          event.specific ? event.label : goal || event.label,
        );
      else
        lastStep =
          event.specific || !goal
            ? (event.state === "failed" ? "步骤失败 · " : "已完成 · ") +
              event.label
            : undefined;
    }
  }
  return [...running.values()].at(-1) || lastStep || goal;
}
