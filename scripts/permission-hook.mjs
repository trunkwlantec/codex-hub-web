// Standalone Codex PermissionRequest hook. No decision is the safe default.
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

async function request() {
  const here = fileURLToPath(import.meta.url);
  const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
  const binding = read("enabled.json");
  if (binding.helper !== basename(here)) return;
  const { pipe, key, device } = read("endpoint.json");
  if (device !== binding.device || !/^\\\\\.\\pipe\\codex-hub-[0-9a-f-]{36}$/.test(pipe)) return;
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 64000) return;
  }
  const event = JSON.parse(input);
  if (event.hook_event_name !== "PermissionRequest" || event.agent_id || event.agent_type ||
      !["Bash", "apply_patch"].includes(event.tool_name)) return;
  const {session_id, turn_id, tool_name, cwd, tool_input} = event;
  const body = JSON.stringify({session_id, turn_id, tool_name, cwd, tool_input});
  const socket = connect(pipe);
  socket.on("error", () => socket.destroy());
  const lines = createInterface({input: socket, crlfDelay: Infinity});
  const nonce = randomUUID();
  const sign = value => createHmac("sha256", key).update(value).digest("hex");
  try {
    socket.write(nonce + "\n");
    let authenticated = false, serverChallenge;
    for await (const line of lines) {
      if (!authenticated) {
        const { proof, challenge } = JSON.parse(line);
        if (proof !== sign("server:" + nonce + ":" + challenge)) return;
        authenticated = true;
        serverChallenge = challenge;
        socket.write(sign("request:" + challenge + ":" + body) + body + "\n");
      } else {
        if (read("enabled.json").device !== device || read("endpoint.json").key !== key) return;
        const {decision, proof} = JSON.parse(line);
        if (proof !== sign("decision:" + serverChallenge + ":" + decision)) return;
        if (decision === "accept") return "allow";
        if (decision === "decline") return "deny";
        return;
      }
    }
  } finally { socket.destroy(); }
}

const timeout = setTimeout(() => { process.stdout.write("{}"); process.exit(0); }, 94000);
try {
  const behavior = await request();
  process.stdout.write(JSON.stringify(behavior
    ? { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior } } } : {}));
} catch { process.stdout.write("{}"); }
finally { clearTimeout(timeout); }
