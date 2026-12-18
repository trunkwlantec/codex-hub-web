// One-time, administrator-mediated transfer from a 1.1 hosted workbench to its owner device.
import { DatabaseSync } from "node:sqlite";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { idPattern } from "../shared/link.ts";

const [operation, input, output] = process.argv.slice(2);
const columns = {
  requests: ["id", "digest", "status", "result"],
  uploads: ["id", "name", "file", "used", "created"],
  previews: ["id", "file"],
  downloads: ["id", "thread", "root", "file"],
  events: ["thread", "turn", "state", "created"],
  settings: ["key", "value"],
};
const keys = ["controller", "controller-marker", "last-observed"];
if (operation === "export" && input && output) {
  const device = path.basename(path.dirname(path.resolve(input)));
  if (!idPattern.test(device) || path.basename(input) !== "web.sqlite") throw Error("请选择旧版 workbenches/<Codex ID>/web.sqlite");
  const db = new DatabaseSync(input, { readOnly: true });
  try {
    db.exec("BEGIN");
    const tables = {};
    for (const [table, fields] of Object.entries(columns)) {
      const select = "SELECT " + fields.join(",") + " FROM " + table;
      tables[table] = table === "settings"
        ? db.prepare(select + " WHERE key IN (?,?,?)").all(...keys)
        : db.prepare(select).all();
    }
    await writeFile(output, JSON.stringify({ version: 1, device, tables }), { flag: "wx", mode: 0o600 });
    console.log("已导出 Codex 工作台索引");
  } finally { db.close(); }
} else if (operation === "import" && input) {
  const state = JSON.parse(await readFile(input, "utf8"));
  const { db, dataDir } = await import("../server/store.ts");
  try {
    const binding = JSON.parse((await readFile(path.join(dataDir, "device.json"), "utf8")).replace(/^\uFEFF/, ""));
    if (state.version !== 1 || !idPattern.test(binding.id) || state.device !== binding.id) throw Error("迁移文件不属于本机当前绑定的 Codex");
    db.exec("BEGIN IMMEDIATE");
    for (const [table, fields] of Object.entries(columns)) {
      const values = fields.map(() => "?").join(",");
      const insert = db.prepare("INSERT OR IGNORE INTO " + table + " (" + fields.join(",") + ") VALUES (" + values + ")");
      for (const row of state.tables[table]) {
        if (table === "settings" && !keys.includes(row.key)) throw Error("设置项无效");
        if (table === "uploads" && (!idPattern.test(row.id) || path.dirname(row.file) !== path.join(dataDir, "uploads") ||
            path.parse(row.file).name !== row.id)) throw Error("附件目录与当前数据目录不匹配");
        insert.run(...fields.map(key => row[key]));
        if (table === "uploads" && row.used) db.prepare("UPDATE uploads SET used=? WHERE id=? AND used IS NULL").run(row.used, row.id);
        if (table === "requests" && row.status !== "pending") {
          db.prepare("UPDATE requests SET status=?,result=? WHERE id=? AND digest=? AND status='pending'").run(row.status, row.result, row.id, row.digest);
        }
      }
    }
    db.exec("COMMIT");
    console.log("Codex 工作台索引已合并到本机");
  } finally { db.close(); }
} else throw Error("Usage: workbench-state.mjs export <web.sqlite> <output.json> | import <input.json>");
