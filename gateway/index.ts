import { gatewayOrigin, isLoopback } from "../shared/portal-origin.ts";
import { portal } from "./app.ts";
import { tunnelListeners } from "./tunnel.ts";
const origin = gatewayOrigin(process.env.PORTAL_ORIGIN || "http://127.0.0.1:8080");
const host = process.env.PORTAL_HOST || "127.0.0.1";
if (origin.startsWith("http:")) {
  if (isLoopback(new URL(origin).hostname) && !isLoopback(host))
    throw Error("Loopback HTTP portals must listen on loopback.");
  console.warn("HTTP uses plaintext for passwords, pairing codes and chats. Use HTTPS for production.");
}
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
