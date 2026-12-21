import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ToolId } from "../shared/tools.ts";
import { fullAgentScope, wholeAgentScope, type ShareRole } from "../shared/collaboration.ts";

// Keep earlier device rows intact for rollback. A missing tool list predates tool selection.
const codexDevice = "(toolIds IS NULL OR instr(',' || toolIds || ',', ',codex,') > 0)";

const derive = promisify(scrypt);
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const fault = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode });
export const sessionAge = 7 * 86400_000;
const presenceWindow = 90_000;
const presenceWriteInterval = 30_000;
export type SessionWriteMode = "scoped" | "thread";
export interface User {
  id: string;
  name: string;
  admin: number;
}
export interface Device {
  id: string;
  name: string;
  lastSeen: number;
  clientVersion: string | null;
  toolIds: string | null;
  owner: string;
}
export function deviceName(input: unknown) {
  if (typeof input !== "string" || !input.trim() || input.trim().length > 64)
    throw fault(400, "Codex 名称须为 1 至 64 个字符");
  return input.trim();
}
async function passwordHash(password: unknown) {
  if (
    typeof password !== "string" ||
    password.length < 12 ||
    password.length > 256
  )
    throw fault(400, "密码须为 12 至 256 个字符");
  const salt = randomBytes(16).toString("hex");
  const hash = ((await derive(password, salt, 64)) as Buffer).toString("hex");
  return { salt, hash };
}
async function passwordMatches(password: string, row?: Record<string, unknown>) {
  const actual = (await derive(password, String(row?.salt ?? "missing-account"), 64)) as Buffer;
  return timingSafeEqual(actual, row ? Buffer.from(String(row.hash), "hex") : Buffer.alloc(64));
}
export class Store {
  db: DatabaseSync;
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(directory, "portal.sqlite"));
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, salt TEXT NOT NULL, hash TEXT NOT NULL, admin INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL, lastSeen INTEGER);
      CREATE TABLE IF NOT EXISTS codes(hash TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, credential TEXT NOT NULL UNIQUE, lastSeen INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS devices_owner ON devices(owner);
      CREATE TABLE IF NOT EXISTS website_tabs(
        id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL, url TEXT NOT NULL, UNIQUE(owner, url)
      );
      CREATE TABLE IF NOT EXISTS codex_shares(
        id TEXT PRIMARY KEY,
        device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        thread TEXT NOT NULL,
        recipient TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        created INTEGER NOT NULL,
        UNIQUE(device, thread, recipient)
      );
      CREATE INDEX IF NOT EXISTS codex_shares_recipient ON codex_shares(recipient, created);
      CREATE TABLE IF NOT EXISTS codex_share_requests(
        grantId TEXT NOT NULL REFERENCES codex_shares(id) ON DELETE CASCADE, requestId TEXT NOT NULL,
        localId TEXT NOT NULL UNIQUE, PRIMARY KEY(grantId,requestId)
      );
      CREATE TABLE IF NOT EXISTS codex_share_uploads(
        grantId TEXT NOT NULL REFERENCES codex_shares(id) ON DELETE CASCADE, uploadId TEXT NOT NULL,
        PRIMARY KEY(grantId,uploadId)
      );
      CREATE TABLE IF NOT EXISTS agent_shares(
        id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        project TEXT NOT NULL, label TEXT NOT NULL, recipient TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('read','operate')), UNIQUE(device,project,recipient)
      );
      CREATE INDEX IF NOT EXISTS agent_shares_recipient ON agent_shares(recipient);
    `);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const fields = this.db
        .prepare("PRAGMA table_info(users)")
        .all()
        .map((r) => r.name);
      if (!fields.includes("createdAt"))
        this.db.exec("ALTER TABLE users ADD COLUMN createdAt INTEGER");
      if (!fields.includes("lastLogin"))
        this.db.exec("ALTER TABLE users ADD COLUMN lastLogin INTEGER");
      if (!fields.includes("tabOrder"))
        this.db.exec("ALTER TABLE users ADD COLUMN tabOrder TEXT NOT NULL DEFAULT '[]'");
      if (!fields.includes("hiddenTabs"))
        this.db.exec("ALTER TABLE users ADD COLUMN hiddenTabs TEXT NOT NULL DEFAULT '[]'");
      const sessionFields = this.db.prepare("PRAGMA table_info(sessions)").all().map(c => c.name);
      if (!sessionFields.includes("lastSeen"))
        this.db.exec("ALTER TABLE sessions ADD COLUMN lastSeen INTEGER");
      this.db.exec("CREATE INDEX IF NOT EXISTS sessions_owner_seen ON sessions(owner,lastSeen)");
      const deviceFields = this.db.prepare("PRAGMA table_info(devices)").all().map(c => c.name);
      if (!deviceFields.includes("clientVersion"))
        this.db.exec("ALTER TABLE devices ADD COLUMN clientVersion TEXT");
      if (!deviceFields.includes("toolIds"))
        this.db.exec("ALTER TABLE devices ADD COLUMN toolIds TEXT");
      const shareFields = this.db.prepare("PRAGMA table_info(codex_shares)").all().map(c => c.name);
      if (!shareFields.includes("role"))
        this.db.exec("ALTER TABLE codex_shares ADD COLUMN role TEXT NOT NULL DEFAULT 'read' CHECK(role IN ('read','operate'))");
      if (!shareFields.includes("writeMode"))
        this.db.exec("ALTER TABLE codex_shares ADD COLUMN writeMode TEXT NOT NULL DEFAULT 'scoped' CHECK(writeMode IN ('scoped','thread'))");
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  listUsers(onlineDeviceIds: string[]) {
    const now = Date.now();
    return this.db
      .prepare(
        `SELECT u.id, u.name, u.createdAt, u.lastLogin, COUNT(d.id) AS deviceCount,
          COUNT(CASE WHEN d.id IN (SELECT value FROM json_each(?)) THEN 1 END) AS onlineDeviceCount,
          EXISTS(SELECT 1 FROM sessions s WHERE s.owner=u.id AND s.expires>? AND s.lastSeen>?) AS online
      FROM users u LEFT JOIN devices d ON d.owner=u.id AND ${codexDevice} WHERE u.admin=0
      GROUP BY u.id ORDER BY u.name COLLATE NOCASE, u.id`,
      )
      .all(JSON.stringify(onlineDeviceIds), now, now - presenceWindow)
      .map(({ online, ...row }) => ({ ...row, online: online === 1 }));
  }
  async changePassword(id: string, session: string, currentPassword: unknown, newPassword: unknown) {
    const row = this.db.prepare("SELECT salt, hash FROM users WHERE id=?").get(id);
    if (!row || typeof currentPassword !== "string" || currentPassword.length > 256 ||
        !await passwordMatches(currentPassword, row))
      throw fault(400, "当前密码不正确");
    const { salt, hash } = await passwordHash(newPassword);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.user(session)?.id !== id) throw fault(401, "请重新登录");
      if (!this.db.prepare("UPDATE users SET salt=?, hash=? WHERE id=? AND hash=?")
        .run(salt, hash, id, row.hash).changes)
        throw fault(409, "密码已更新，请使用最新密码重试");
      this.db.prepare("DELETE FROM sessions WHERE owner=? AND hash<>?").run(id, digest(session));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async resetPassword(id: string, password: unknown) {
    const { salt, hash } = await passwordHash(password);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (
        !this.db
          .prepare("UPDATE users SET salt=?, hash=? WHERE id=? AND admin=0")
          .run(salt, hash, id).changes
      )
        throw fault(404, "普通用户不存在");
      this.db.prepare("DELETE FROM sessions WHERE owner=?").run(id);
      this.db.prepare("DELETE FROM codes WHERE owner=?").run(id);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  deleteUser(id: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (
        !this.db.prepare("SELECT id FROM users WHERE id=? AND admin=0").get(id)
      )
        throw fault(404, "普通用户不存在");
      const devices = this.devices(id).map((d) => d.id);
      this.db.prepare("DELETE FROM codes WHERE owner=?").run(id);
      this.db.prepare("DELETE FROM sessions WHERE owner=?").run(id);
      this.db.prepare("DELETE FROM devices WHERE owner=?").run(id);
      this.db.prepare("DELETE FROM users WHERE id=? AND admin=0").run(id);
      this.db.exec("COMMIT");
      return devices;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async createUser(name: unknown, password: unknown, admin = false) {
    if (typeof name !== "string" || !/^[\p{L}\p{N}_.-]{1,48}$/u.test(name))
      throw fault(400, "账号限 1 至 48 位字母、数字、点、横线或下划线");
    const { salt, hash } = await passwordHash(password);
    const user = { id: randomUUID(), name, admin: Number(admin) };
    const result = this.db
      .prepare(
        "INSERT INTO users(id,name,salt,hash,admin,createdAt) VALUES (?,?,?,?,?,?) ON CONFLICT(name) DO NOTHING",
      )
      .run(user.id, name, salt, hash, user.admin, Date.now());
    if (!result.changes) throw fault(409, "账号已存在");
    return user;
  }
  async login(name: unknown, password: unknown) {
    if (
      typeof name !== "string" ||
      typeof password !== "string" ||
      name.length > 48 ||
      password.length > 256
    )
      throw fault(401, "账号或密码错误");
    const row = this.db.prepare("SELECT * FROM users WHERE name=?").get(name);
    if (!await passwordMatches(password, row) || !row)
      throw fault(401, "账号或密码错误");
    const token = randomBytes(32).toString("hex");
    const now = Date.now();
    this.db.prepare("DELETE FROM sessions WHERE expires<=?").run(now);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (
        !this.db
          .prepare("UPDATE users SET lastLogin=? WHERE id=? AND hash=?")
          .run(now, row.id, row.hash).changes
      )
        throw fault(401, "账号或密码错误");
      this.db
        .prepare("INSERT INTO sessions (hash,owner,expires,lastSeen) VALUES (?,?,?,?)")
        .run(digest(token), row.id, now + sessionAge, now);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { token, user: { id: row.id, name: row.name, admin: row.admin } };
  }
  user(token: string) {
    return this.db
      .prepare(
        "SELECT u.id,u.name,u.admin FROM users u JOIN sessions s ON u.id=s.owner WHERE s.hash=? AND s.expires>?",
      )
      .get(digest(token), Date.now()) as unknown as User | undefined;
  }
  touchSession(token: string) {
    const now = Date.now();
    this.db.prepare("UPDATE sessions SET lastSeen=? WHERE hash=? AND expires>? AND (lastSeen IS NULL OR lastSeen<=?)")
      .run(now, digest(token), now, now - presenceWriteInterval);
  }
  logout(token: string) {
    this.db.prepare("DELETE FROM sessions WHERE hash=?").run(digest(token));
  }
  issue(owner: string) {
    if (
      !this.db.prepare("SELECT 1 FROM users WHERE id=? AND admin=0").get(owner)
    )
      throw fault(403, "请使用普通用户账号绑定 Codex");
    const code = randomBytes(8).toString("hex").toUpperCase(),
      expires = Date.now() + 600_000;
    this.db.prepare("DELETE FROM codes WHERE expires<=?").run(Date.now());
    this.db
      .prepare("INSERT INTO codes VALUES (?,?,?)")
      .run(digest(code), owner, expires);
    return { code: code.match(/.{4}/g)!.join("-"), expires };
  }
  enroll(input: unknown, label: unknown, previousToken?: string, tool?: ToolId) {
    const name = deviceName(label);
    if (typeof input !== "string" || input.length > 32)
      throw fault(400, "接入码无效或已过期");
    const hash = digest(input.replaceAll("-", "").trim().toUpperCase());
    if (tool !== undefined && tool !== "codex") throw fault(400, "不支持该接入工具");
    const id = randomUUID(),
      token = randomBytes(32).toString("hex");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const code = this.db
        .prepare(
          "DELETE FROM codes WHERE hash=? AND expires>? AND owner IN (SELECT id FROM users WHERE admin=0) RETURNING owner",
        )
        .get(hash, Date.now());
      if (!code) throw fault(400, "接入码无效或已过期");
      if (previousToken) {
        const device = this.authenticate(previousToken);
        if (device && device.owner === code.owner) {
          this.db.exec("COMMIT");
          return { id: device.id, token: previousToken };
        }
      }
      this.db
        .prepare("INSERT INTO devices(id,owner,name,credential,lastSeen,toolIds) VALUES (?,?,?,?,?,?)")
        .run(id, code.owner, name, digest(token), Date.now(), tool ?? null);
      this.db.exec("COMMIT");
      return { id, token };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  authenticate(token: string) {
    return this.db
      .prepare(
        `SELECT id,owner,name,lastSeen,clientVersion,toolIds FROM devices WHERE credential=? AND ${codexDevice} AND owner IN (SELECT id FROM users WHERE admin=0)`,
      )
      .get(digest(token)) as unknown as Device | undefined;
  }
  devices(owner: string) {
    return this.db
      .prepare(
        `SELECT id,name,lastSeen,clientVersion,toolIds FROM devices WHERE owner=? AND ${codexDevice} ORDER BY rowid`,
      )
      .all(owner) as unknown as Omit<Device, "owner">[];
  }
  tabPreferences(owner: string) {
    const row = this.db.prepare("SELECT tabOrder,hiddenTabs FROM users WHERE id=?").get(owner);
    const keys = (value: unknown) => (JSON.parse(String(value ?? "[]")) as string[]).filter(key =>
      /^(?:inbox|[a-f\d-]{36}:codex|(?:web|shared):[a-f\d-]{36})$/i.test(key));
    return { tabOrder: keys(row?.tabOrder), hiddenTabs: keys(row?.hiddenTabs) };
  }
  saveTabOrder(owner: string, order: string[], hidden?: string[]) {
    this.db.prepare("UPDATE users SET tabOrder=?,hiddenTabs=COALESCE(?,hiddenTabs) WHERE id=?")
      .run(JSON.stringify(order), hidden ? JSON.stringify(hidden) : null, owner);
  }
  websites(owner: string) {
    return this.db.prepare("SELECT id,title,url FROM website_tabs WHERE owner=? ORDER BY rowid").all(owner);
  }
  saveWebsite(owner: string, id: string | undefined, title: string, url: string) {
    const rows = this.websites(owner);
    if (id && !rows.some(row => row.id === id)) throw fault(404, "网址标签不存在");
    if (rows.some(row => row.id !== id && row.url === url)) throw fault(409, "此网址已添加");
    if (id) {
      this.db.prepare("UPDATE website_tabs SET title=?, url=? WHERE id=? AND owner=?").run(title, url, id, owner);
    } else {
      if (rows.length >= 30) throw fault(400, "最多可添加 30 个网址");
      id = randomUUID();
      this.db.prepare("INSERT INTO website_tabs(id,owner,title,url) VALUES (?,?,?,?)").run(id, owner, title, url);
    }
    return { id, title, url };
  }
  removeWebsite(owner: string, id: string) {
    if (!this.db.prepare("DELETE FROM website_tabs WHERE id=? AND owner=?").run(id, owner).changes)
      throw fault(404, "网址标签不存在");
    const { tabOrder, hiddenTabs } = this.tabPreferences(owner);
    const keep = (key: string) => key !== "web:" + id;
    this.saveTabOrder(owner, tabOrder.filter(keep), hiddenTabs.filter(keep));
  }
  owned(owner: string, id: string) {
    const device = this.db.prepare(`SELECT id FROM devices WHERE owner=? AND id=? AND ${codexDevice}`).get(owner, id);
    if (!device) throw fault(404, "Codex 不存在");
    return ["codex"];
  }
  shareRecipients(owner: string, device: string, thread: string) {
    this.owned(owner, device);
    return this.db.prepare(`SELECT s.id,u.name,s.role,s.writeMode FROM codex_shares s
      JOIN users u ON u.id=s.recipient WHERE s.device=? AND s.thread=? ORDER BY s.created,s.id`).all(device, thread);
  }
  recipient(owner: string, name: unknown) {
    if (typeof name !== "string" || !/^[\p{L}\p{N}_.-]{1,48}$/u.test(name.trim()))
      throw fault(400, "请输入有效用户名");
    const account = this.db.prepare("SELECT id,name,admin FROM users WHERE name=?").get(name.trim()) as unknown as User | undefined;
    if (!account) throw fault(404, "找不到该用户");
    if (account.admin || account.id === owner) throw fault(400, "该账号无法接收共享");
    return account;
  }
  share(owner: string, device: string, thread: string, recipient: User, title: string, role: ShareRole = "read", writeMode: SessionWriteMode = "scoped") {
    this.owned(owner, device);
    const current = this.recipient(owner, recipient.name);
    if (current.id !== recipient.id) throw fault(404, "找不到该用户");
    const id = randomUUID();
    const result = this.db.prepare(`INSERT INTO codex_shares(id,device,thread,recipient,title,created,role,writeMode) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(device,thread,recipient) DO NOTHING`).run(id, device, thread, recipient.id, title, Date.now(), role, writeMode);
    if (!result.changes) throw fault(409, "已共享给该用户");
    return { id, name: recipient.name, role };
  }
  changeShareRole(owner: string, device: string, thread: string, id: string, role: ShareRole, writeMode?: SessionWriteMode) {
    this.owned(owner, device);
    if (!this.db.prepare("UPDATE codex_shares SET role=?,writeMode=COALESCE(?,writeMode) WHERE id=? AND device=? AND thread=?")
      .run(role, writeMode ?? null, id, device, thread).changes)
      throw fault(404, "共享已取消或不存在");
  }
  revokeShare(owner: string, device: string, thread: string, id: string) {
    this.owned(owner, device);
    if (!this.db.prepare("DELETE FROM codex_shares WHERE id=? AND device=? AND thread=?").run(id, device, thread).changes)
      throw fault(404, "共享已取消或不存在");
  }
  incomingShares(recipient: string) {
    return this.db.prepare(`SELECT s.id,s.title,s.role,u.name AS ownerName FROM codex_shares s
      JOIN devices d ON d.id=s.device JOIN users u ON u.id=d.owner
      WHERE s.recipient=? ORDER BY s.created DESC,s.id`).all(recipient);
  }
  outgoingShares(owner: string) {
    return this.db.prepare(`SELECT s.id,s.title,s.role,s.writeMode,s.device,s.thread,s.created,d.name AS deviceName,u.name FROM codex_shares s
      JOIN devices d ON d.id=s.device JOIN users u ON u.id=s.recipient
      WHERE d.owner=? ORDER BY s.created DESC,s.id`).all(owner);
  }
  outgoingAgents(owner: string) {
    return this.db.prepare(`SELECT s.id,s.device,s.project,s.label,s.role,'codex' AS tool,d.name AS deviceName,u.name
      FROM agent_shares s JOIN devices d ON d.id=s.device JOIN users u ON u.id=s.recipient
      WHERE d.owner=? ORDER BY d.name COLLATE NOCASE,u.name COLLATE NOCASE,s.id`).all(owner);
  }
  incomingShare(recipient: string, id: string) {
    return this.db.prepare("SELECT device,thread,role,writeMode FROM codex_shares WHERE id=? AND recipient=?")
      .get(id, recipient) as { device: string; thread: string; role: ShareRole; writeMode: SessionWriteMode } | undefined;
  }
  sessionShareRequest(grant: string, id: string, reserve = false, verifiedPlanTurn?: string) {
    if (reserve) this.db.prepare("INSERT OR IGNORE INTO codex_share_requests VALUES (?,?,?)").run(grant, id, verifiedPlanTurn ?? randomUUID());
    return this.db.prepare("SELECT localId FROM codex_share_requests WHERE grantId=? AND requestId=?").get(grant, id)?.localId as string | undefined;
  }
  recordSessionShareUpload(grant: string, id: string) {
    this.db.prepare("INSERT OR IGNORE INTO codex_share_uploads VALUES (?,?)").run(grant, id);
  }
  sessionShareOwnsUpload(grant: string, id: string) {
    return !!this.db.prepare("SELECT 1 FROM codex_share_uploads WHERE grantId=? AND uploadId=?").get(grant, id);
  }
  agentGrants(owner: string, device: string, tool: ToolId = "codex") {
    this.owned(owner, device);
    return this.db.prepare(`SELECT s.id,s.project,s.label,s.role,u.name FROM agent_shares s
      JOIN users u ON u.id=s.recipient WHERE s.device=? ORDER BY s.label,u.name`).all(device);
  }
  grantAgent(owner: string, device: string, project: string, label: string, recipient: User, role: ShareRole, tool: ToolId = "codex") {
    this.owned(owner, device);
    const current = this.recipient(owner, recipient.name);
    if (current.id !== recipient.id) throw fault(404, "找不到该用户");
    this.db.prepare(`INSERT INTO agent_shares VALUES (?,?,?,?,?,?)
      ON CONFLICT(device,project,recipient) DO UPDATE SET role=excluded.role,label=excluded.label`)
      .run(randomUUID(), device, project, label, recipient.id, role);
  }
  grantFullAgent(owner: string, device: string, recipient: User, tool: ToolId) {
    if (!this.owned(owner, device).includes(tool)) throw fault(404, "此智能体未接入该工具");
    const current = this.recipient(owner, recipient.name);
    if (current.id !== recipient.id) throw fault(404, "找不到该用户");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const label = "整个智能体";
        const existing = this.db.prepare("SELECT id FROM agent_shares WHERE device=? AND recipient=? AND project IN (?,?) ORDER BY project DESC LIMIT 1")
          .get(device, recipient.id, wholeAgentScope, fullAgentScope);
        this.db.prepare("DELETE FROM agent_shares WHERE device=? AND recipient=?").run(device, recipient.id);
        this.db.prepare("INSERT INTO agent_shares VALUES (?,?,?,?,?,'operate')")
          .run(existing?.id ?? randomUUID(), device, fullAgentScope, label, recipient.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  revokeAgent(owner: string, device: string, grant: string, tool: ToolId = "codex") {
    this.owned(owner, device);
    const result = this.db.prepare("DELETE FROM agent_shares WHERE id=? AND device=?").run(grant, device);
    if (!result.changes)
      throw fault(404, "共享已取消或不存在");
  }
  incomingAgents(recipient: string) {
    return this.db.prepare(`SELECT s.id,s.device,s.project,s.label,s.role,'codex' AS tool,d.name,u.name AS ownerName
      FROM agent_shares s JOIN devices d ON d.id=s.device JOIN users u ON u.id=d.owner
      WHERE s.recipient=? ORDER BY d.rowid,s.label`).all(recipient);
  }
  incomingAgent(recipient: string, id: string) {
    return this.db.prepare("SELECT device,project,role,'codex' AS tool FROM agent_shares WHERE id=? AND recipient=?")
      .get(id, recipient) as { device: string; project: string; role: ShareRole; tool: ToolId } | undefined;
  }
  rename(owner: string, id: string, name: unknown) {
    this.owned(owner, id);
    this.db
      .prepare("UPDATE devices SET name=? WHERE id=? AND owner=?")
      .run(deviceName(name), id, owner);
  }
  revoke(owner: string, id: string) {
    this.owned(owner, id);
    this.db
      .prepare("DELETE FROM devices WHERE id=? AND owner=?")
      .run(id, owner);
  }
  seen(id: string) {
    this.db
      .prepare("UPDATE devices SET lastSeen=? WHERE id=?")
      .run(Date.now(), id);
  }
  connected(id: string, version: string | null) {
    this.db.prepare("UPDATE devices SET lastSeen=?,clientVersion=? WHERE id=?").run(Date.now(), version, id);
  }
  rememberTools(id: string, tools: string[]) {
    const value = tools.slice().sort().join(",");
    this.db.prepare("UPDATE devices SET toolIds=? WHERE id=? AND toolIds IS NOT ?").run(value, id, value);
  }
}
