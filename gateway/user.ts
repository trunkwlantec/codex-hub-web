import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { Store } from "./store.ts";

const name = process.argv[2];
if (!name) throw Error("用法：npm run user:add -- 用户名 [--admin]");
let muted = false;
const output = new Writable({
  write(chunk, _enc, done) {
    if (!muted) process.stdout.write(chunk);
    done();
  },
});
const rl = createInterface({
  input: process.stdin,
  output,
  terminal: !!process.stdin.isTTY,
});
const store = new Store(process.env.PORTAL_DATA || ".data");
try {
  process.stdout.write("新账号密码（至少 12 位）：");
  muted = true;
  const password = await rl.question("");
  await store.createUser(name, password, process.argv.includes("--admin"));
  console.log("\n账号已创建");
} catch (e) {
  console.error("\n" + (e as Error).message);
  process.exitCode = 1;
} finally {
  rl.close();
  store.db.close();
}
