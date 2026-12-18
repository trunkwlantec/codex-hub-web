import { createConnection } from "node:net";
import { readdir } from "node:fs/promises";
export const pipeRoot = "//./pipe/".replaceAll("/", "\\");

export async function desktopPipes() {
  const pipes = new Set<string>();
  if (process.env.CODEX_APP_TOOLS_PIPE_PATH) pipes.add(process.env.CODEX_APP_TOOLS_PIPE_PATH);
  for (const name of await readdir(pipeRoot).catch(() => []))
    if (/^codex-app-tools-[\da-f-]+$/i.test(name)) pipes.add(pipeRoot + name);
  return [...pipes];
}
type Arguments = Record<string, unknown>;
// A connection carries one framed request. Killing a timed-out read never cancels another request.
export async function pipeRpc(
  pipe: string,
  method: string,
  params: Arguments,
  timeout = 12000,
): Promise<any> {
  const body = Buffer.from(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  );
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return new Promise((resolve, reject) => {
    const socket = createConnection(pipe);
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(
      () => socket.destroy(new Error("桌面响应超时")),
      timeout,
    );
    socket.once("connect", () => socket.write(Buffer.concat([header, body])));
    socket.on("data", (part) => {
      buffer = Buffer.concat([buffer, Buffer.from(part)]);
      if (buffer.length < 4) return;
      const size = buffer.readUInt32LE();
      if (size > 32 * 1024 * 1024) {
        socket.destroy(new Error("桌面响应过大"));
        return;
      }
      if (buffer.length < size + 4) return;
      try {
        const response = JSON.parse(buffer.subarray(4, 4 + size).toString());
        if (response.error) reject(new Error(response.error.message));
        else resolve(response.result);
      } catch (e) {
        reject(e);
      }
      socket.destroy();
    });
    socket.once("error", reject);
    socket.once("close", () => {
      clearTimeout(timer);
      reject(new Error("桌面连接已断开"));
    });
  });
}
