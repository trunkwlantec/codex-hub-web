import { portal } from "./app.ts";
import { tunnelListeners } from "./tunnel.ts";
const origin = process.env.PORTAL_ORIGIN || "http://127.0.0.1:8080";
const host = process.env.PORTAL_HOST || "127.0.0.1";
if (new URL(origin).protocol === "http:" && !["localhost","127.0.0.1","::1"].includes(host))
  throw Error("HTTP development servers must listen on loopback.");
const { app } = await portal({
  directory: process.env.PORTAL_DATA || ".data",
  origin,
});
const edge = process.env.PORTAL_TUNNEL === "1" ? tunnelListeners(app, origin) : undefined;
const address = await app.listen({
  port: Number(process.env.PORTAL_PORT || 8080),
  host,
});
await edge?.listen(host);
console.log("聚合服务已启动", address);
for (const event of ["SIGINT", "SIGTERM"])
  process.once(event, () => void app.close());
