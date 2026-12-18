import { isIP } from "node:net";

export function isLoopback(host: string) {
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host);
}

// Never infer trust from a DNS name or a private-looking prefix.
export function isLanAddress(host: string) {
  const ip = host.replace(/^\[|\]$/g, "");
  if (isIP(ip) === 6) return /^f[cd][0-9a-f]{2}:/i.test(ip);
  if (isIP(ip) !== 4) return false;
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function gatewayOrigin(input: string, publicHttp = process.env.PORTAL_ALLOW_PUBLIC_HTTP === "1") {
  const url = new URL(input);
  if (!/^https?:\/\//i.test(input.trim()) || /[\\\r\n\t?#]/.test(input) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
      !["http:", "https:"].includes(url.protocol))
    throw Error("请输入 HTTP 或 HTTPS 服务端地址，不能包含路径、查询参数或凭据");
  if (url.protocol === "http:" && !isLoopback(url.hostname) && !isLanAddress(url.hostname) && !publicHttp)
    throw Error("HTTP 默认仅限本机和局域网 IP。请使用 HTTPS，或在两端显式设置 PORTAL_ALLOW_PUBLIC_HTTP=1。");
  return url.origin;
}
