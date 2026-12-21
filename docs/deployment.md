# Self-hosting Codex Hub

## Optional HTTP for trusted networks

Use `docker compose -f compose.http.yaml` instead of the HTTPS stack. Set `PORTAL_HTTP_IP` to a private IPv4 address assigned to the Docker host and optionally set `PORTAL_HTTP_PORT` (default 8080). Use that exact origin in both browsers and clients. Only allow trusted sources at the firewall. The standalone file uses the same volume name. Stop the previous stack without removing volumes before switching. Re-pair clients when changing the origin.

Default HTTP destinations are loopback, RFC 1918 IPv4 addresses and IPv6 ULA literals. Names, including LAN DNS names, require HTTPS by default. The portal checks direct peer addresses for HTTP and WebSocket requests. Proxies and NAT can hide a public peer. Never expose the LAN listener through port forwarding. For source installations set `PORTAL_HOST` to the private IP and `PORTAL_ORIGIN` to the complete URL.

**Unsafe exception for public HTTP.** Only for isolated testing, configure `PORTAL_ALLOW_PUBLIC_HTTP=1` on the portal and independently in each Windows client's `app/.env` next to `portal-origin.txt`. With the HTTP Compose file, keep `PORTAL_HTTP_IP` as the host interface and set `PORTAL_HTTP_HOST` to the advertised IP or hostname without a port if different. Recreate the portal and restart the client. Remove both flags and restart to disable this exception. These settings expose credentials and conversations in cleartext. Use HTTPS for normal access. Web Push requires a secure browser context.

## HTTPS with Caddy

For direct HTTPS, use a dedicated hostname and the base `compose.yaml` only. Skip the loopback override in the [quick start](../README.md#start-a-portal). Point DNS at the public address and route TCP ports 80 and 443 to the Docker host. Set `PORTAL_DOMAIN` in `.env` to the hostname alone, then run `docker compose up -d --build`. On a new deployment, create the administrator with `docker compose exec portal npm run user:add -- admin --admin`. Keep the Compose project name stable across upgrades so Docker reuses the same named volumes. Caddy handles public TLS. Only Caddy publishes host ports. The portal's /healthz route returns a JSON status.

~~~sh
docker compose ps
docker compose logs --tail=50 portal
curl -fsS https://hub.example.com/healthz
~~~

Replace the example hostname in every command. Keep log output private. If the portal loads but no hosts connect, verify the public origin, WebSocket upgrades, proxy timeouts and any edge access policies for the connector. Check that Codex Desktop is running under the same interactive Windows user as the connector.

## Optional Cloudflare Tunnel

This variant runs `cloudflared` inside Compose. Use it instead of the [host-based proxy](../README.md#access-codex-hub-away-from-home). Omit `compose.override.yaml` and use a Compose version supporting the !reset tag. Set PORTAL_DOMAIN, CLOUDFLARED_IMAGE (prefer an immutable digest) and TUNNEL_TOKEN_PATH in .env. Use an absolute path to a token file outside the repository, readable by cloudflared. Configure the tunnel for your public hostname, preserve the original Host header, require HTTPS at the edge, and forward to `http://portal:8081` over the private Compose network.

~~~sh
docker compose -f compose.yaml -f compose.tunnel.yaml config --quiet
docker compose -f compose.yaml -f compose.tunnel.yaml up -d --build
docker compose -f compose.yaml -f compose.tunnel.yaml exec portal npm run user:add -- admin --admin
~~~

Use both -f arguments for subsequent operations. This configuration replaces Caddy with cloudflared. Never publish ports 8080 or 8081 directly. Restrict access at the edge to trusted users and machines.

## Existing TLS proxy

Build the Dockerfile with docker build -t codex-hub:0.8.14 . or use a versioned image you have already published. Run one portal with a persistent writable volume at /data, set PORTAL_ORIGIN to the exact public HTTPS origin, and proxy all paths including upgrades to port 8080 on a private network. Preserve the public Host header. No path prefix is supported. The portal personalizes the Windows download with this origin. Its ZIP checksum therefore differs from a generic release ZIP. Verify a site-specific ZIP against a digest obtained independently from the operator.

## Backup and recovery

Keep a protected backup of the whole portal_data volume including SQLite and its sidecar files. Back up Windows state and Codex workspaces separately. Stop writes before copying. For example, on the default Compose deployment, from the project directory on Linux, use a private backup path outside the repository.

~~~sh
umask 077
docker compose stop portal
docker compose run --rm --no-deps -T portal tar -C /data -czf - . > ../portal-backup.tar.gz
tar -tzf ../portal-backup.tar.gz
docker compose start portal
~~~

Test restores on an isolated instance with an empty volume before relying on a backup. Feed the archive into docker compose run --rm --no-deps -T portal tar -C /data -xzf - while the target service is stopped. Never restore over a live database. Restoring an old snapshot may restore revoked credentials. Review bindings and access grants before reopening traffic.

Before an upgrade, keep the previous image and matching backup. Rebuild from the new release, check /healthz and verify a test login and connection. To roll back, use the matching old version and data snapshot. Avoid docker compose down -v, which deletes persistent volumes.

## 中文要点

默认部署由 Caddy 自动处理 HTTPS。使用隧道时请保留两个配置文件参数，源站使用容器内地址 `http://portal:8081`。更新时保持 Compose 项目名不变，先停写并备份完整数据卷，保留旧镜像。恢复时先在隔离环境使用空卷演练，确认授权、登录和接入正常。

## Signed module updates

The generic ZIP and default Docker image require manual upgrades. For a single HTTPS site, build on a trusted machine with Node.js 24 and the Windows or Mono build tools. Keep an Ed25519 private key in PEM format outside the repository and Docker build context. Set `PORTAL_ORIGIN` to the exact HTTPS origin and `CODEX_HUB_SIGNING_KEY` to the key file path for the build only. Run `npm ci` and `npm run client:pack`. Never give the running server the signing key.

Mount the resulting `release` directory read-only at `/app/release` on the matching portal version. Distribute that site's ZIP to Windows users once. For subsequent versions build with the same key and origin and deploy both the ZIP and its adjacent `.zip.update` file. The client checks the signature, origin, host compatibility and version before applying a module update while idle. Changes to the host, native UI, dependencies or signing key require a new full client.
