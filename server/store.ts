import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const dataDir = path.resolve(
  process.env.CODEX_WEB_DATA ||
    path.join(process.env.LOCALAPPDATA || homedir(), "AIHubWebOSS"),
);
mkdirSync(dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(dataDir, "web.sqlite"));
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=4000;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, digest TEXT NOT NULL, status TEXT NOT NULL, result TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS collaboration_requests (id TEXT PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE, scope TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS collaboration_uploads (id TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE, scope TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS collaboration_threads (thread TEXT PRIMARY KEY, project TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS collaboration_threads_project ON collaboration_threads(project);
CREATE TABLE IF NOT EXISTS desktop_shared_threads (tool TEXT NOT NULL, project TEXT NOT NULL, thread TEXT NOT NULL,
  PRIMARY KEY(tool,thread));
CREATE TABLE IF NOT EXISTS collaboration_turns (directory TEXT PRIMARY KEY, thread TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS uploads (id TEXT PRIMARY KEY, name TEXT NOT NULL, file TEXT NOT NULL, used TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS downloads (id TEXT PRIMARY KEY, thread TEXT NOT NULL, root TEXT NOT NULL, file TEXT NOT NULL, UNIQUE(thread,file));
CREATE TABLE IF NOT EXISTS output_previews (id TEXT PRIMARY KEY, thread TEXT NOT NULL, root TEXT NOT NULL, file TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS previews (id TEXT PRIMARY KEY, file TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS preview_threads (id TEXT PRIMARY KEY, thread TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, thread TEXT NOT NULL, turn TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(thread,turn,state));
CREATE TABLE IF NOT EXISTS subscriptions (endpoint TEXT PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS deliveries (event INTEGER NOT NULL, endpoint TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retryAt INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(event,endpoint));
`);
export function getSetting(key: string): string | undefined {
  return db.prepare("SELECT value FROM settings WHERE key=?").get(key)
    ?.value as string | undefined;
}
export function setSetting(key: string, value: string) {
  db.prepare("INSERT OR REPLACE INTO settings VALUES (?,?)").run(key, value);
}
export function problem(message: string, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}
export const uuid = (s: unknown): s is string =>
  typeof s === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(s);
