import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isIPv4 } from "node:net";

const run = promisify(execFile);
export function tailnetV4(ip: string) {
  return (
    isIPv4(ip) &&
    ip.split(".")[0] === "100" &&
    Number(ip.split(".")[1]) >= 64 &&
    Number(ip.split(".")[1]) <= 127
  );
}

export function tailnetVerifier(allowedLogin: string) {
  const cache = new Map<string, number>();
  return async (peer: string, port: number) => {
    if (!allowedLogin || !tailnetV4(peer)) return false;
    if ((cache.get(peer) ?? 0) > Date.now()) return true;
    cache.delete(peer);
    try {
      const { stdout } = await run(
        "tailscale.exe",
        ["whois", "--json", peer + ":" + port],
        {
          windowsHide: true,
          timeout: 5000,
          maxBuffer: 1024 * 1024,
        },
      );
      const login = JSON.parse(stdout).UserProfile?.LoginName;
      if (
        typeof login !== "string" ||
        login.toLowerCase() !== allowedLogin.toLowerCase()
      )
        return false;
      cache.set(peer, Date.now() + 15000);
      return true;
    } catch {
      return false;
    }
  };
}
