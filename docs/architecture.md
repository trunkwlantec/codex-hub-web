# Architecture

~~~text
Browser  ── HTTPS / WSS ──► TLS proxy ──► Fastify portal ◄── outbound WSS ── Windows connector
                                              │                                  │
                                     SQLite and push keys               loopback workbench
                                                                                 │
                                                               Shared App Server + Codex Desktop
~~~

## Request lifecycle

1. A portal admin creates accounts. A regular user generates a 10-minute single-use code. The connector exchanges the code for a device credential and opens an authenticated connection.
2. The browser selects a host tab. The portal checks the session and the requested resource against ownership and sharing grants. It routes supported operations to the connected host. Browsers never receive a host's device credential.
3. Windows runs a local workbench under the signed-in user. The connector uses a loopback service with a per-process secret. The workbench reads history and coordinates desktop actions, uploads and receipts. A write with an uncertain result must be reconciled with its original request ID before retrying.
4. A disconnected host stays in the tab list. Revoking a binding invalidates its credential. Restarting the portal disconnects live sockets. Hosts must reconnect before new work can be sent.

## Data locations

| Location | Examples |
| --- | --- |
| Portal volume | Account password hashes, session and device credential digests, pairing code digests, host names and activity, website URLs, sharing metadata including titles and request references, push subscriptions and keys |
| Windows | Codex history, workspaces, attachments, operation receipts, binding and connector logs |
| Browser | Session cookie, per-host preferences, drafts and pending operation state |

Content passes through the portal and TLS termination point during use. The design provides no end-to-end encryption between browser and host. Optional notifications also involve the browser vendor's push service. Use a single portal instance. Relay connections live in that process.

## Source map

- **gateway/** — account APIs, SQLite, authorization, relay, push and tunnel listener
- **client/windows/** — Windows Forms connector and diagnostic scripts
- **bridge/** and **server/** — host connection, local workbench and Codex integration
- **shared/** — protocol, capabilities and release naming
- **src/** and **public/** — portal and workbench UI, icons and browser workers
- **scripts/** and **test/** — packaging and verification
