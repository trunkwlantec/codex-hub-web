import { clientVersion, windowsPackage } from "../shared/client-packages.ts";
// End-to-end browser check with isolated users, two real WebSocket connections and deterministic desktops.
import { chromium, expect, type Locator, type Page } from "@playwright/test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { portal } from "../gateway/app.ts";
import { connectDevice } from "../server/connector.ts";
import type { TurnIssue } from "../src/api.ts";
import { codexApprovalCapability, type CodexApproval } from "../shared/codex-approval.ts";

async function pasteScreenshot(input: Locator) {
  const result = await input.evaluate(async element => {
    const data = new DataTransfer();
    data.setData("text/plain", "普通文字");
    const paste = () => element.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true, cancelable: true, clipboardData: data,
    }));
    const textAllowed = paste();
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#f5f7fa";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#222831";
    ctx.font = "bold 35px sans-serif";
    ctx.fillText("Codex Hub", 90, 84);
    ctx.font = "26px sans-serif";
    ctx.fillText("新建会话", 90, 172);
    ctx.fillText("项目", 90, 240);
    const png = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
    data.items.add(new File([png], "image", { type: "image/png" }));
    return { textAllowed, imageHandled: !paste() };
  });
  assert.deepEqual(result, { textAllowed: true, imageHandled: true });
}

const reserve = createServer();
await new Promise<void>((r) => reserve.listen(0, "127.0.0.1", r));
const port = (reserve.address() as AddressInfo).port;
await new Promise<void>((r) => reserve.close(() => r()));
const origin = "http://127.0.0.1:" + port,
  directory = await mkdtemp(join(tmpdir(), "portal-browser-"));
const { app, store, relay } = await portal({ origin, directory, pushTransport: async () => {} });
await app.listen({ port, host: "127.0.0.1" });
const password = randomUUID();
const owner = await store.createUser("demo", password);
const threadId = randomUUID(),
  projectId = "same-project";
const agents: ReturnType<typeof connectDevice>[] = [];
const browser = await chromium.launch({
  channel: process.env.BROWSER_CHANNEL || "msedge",
  headless: true,
  args: ["--no-proxy-server"],
});
async function checkWebsite(page: Page, width: number) {
  const settings = page.locator(".deviceBar").getByRole("button", { name: "设置" });
  const tabs = page.locator(".deviceTabs");
  const url = "https://docs.example.test/guide?lang=zh#intro";
  let requests = 0;
  await page.route("https://docs.example.test/**", route => {
    requests++;
    return route.fulfill({
      contentType: "text/html",
      body: '<h1>Embedded guide</h1><a href="/chapter">Chapter</a><input><div style="height:3000px"></div>',
    });
  });
  await settings.click();
  const menu = page.locator(".settingsMenu");
  const current = menu.getByRole("group", { name: "当前 Codex", exact: true });
  await expect(current).toContainText("家用电脑");
  await expect(current.getByRole("button")).toHaveText(["Codex 设置", "共享 Codex"]);
  await expect(menu.getByRole("group", { name: "全局设置" }).getByRole("button", { name: "添加网址" })).toBeVisible();
  assert(await menu.evaluate(el => el.scrollWidth <= el.clientWidth));
  await menu.screenshot({path:join(tmpdir(), "hub-settings-" + width + ".png")});
  await page.getByRole("button", { name: "English", exact: true }).click();
  await expect(menu.getByRole("group", { name: "Current Codex" })).toBeVisible();
  await expect(menu.getByRole("group", { name: "Global settings" })).toBeVisible();
  assert(await menu.evaluate(el => el.scrollWidth <= el.clientWidth));
  await expect(page.getByRole("button", { name: "Change password" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Share Codex", exact: true })).toBeVisible();
  await expect(tabs.getByRole("button", { name: "Shared with me", exact: true })).toBeVisible();
  await expect(page.locator(".workspacePane .shell")).toContainText("New chat");
  await expect(page.locator(".workspacePane .brand b")).toHaveText("Codex Hub");
  await page.getByRole("button", { name: "中文", exact: true }).click();
  await expect(page.getByRole("button", {name:"编辑网址"})).toHaveCount(0);
  await page.getByRole("button", {name:"添加网址"}).click();
  const form = page.getByRole("dialog", {name:"添加网址"});
  const add = form.getByRole("button", {name:"添加网址"});
  await form.getByLabel("网址", {exact:true}).fill(url);
  await expect(add).toBeDisabled();
  await form.getByLabel("标题", {exact:true}).fill("团队文档");
  await form.screenshot({path:join(tmpdir(), "website-dialog-" + width + ".png")});
  await add.click();
  const website = tabs.getByRole("button", {name:"团队文档"});
  await expect(website).toHaveAttribute("aria-current", "page");
  await expect(page.frameLocator(".websitePane iframe").getByRole("heading")).toHaveText("Embedded guide");
  await expect(page.locator(".websitePane iframe")).toHaveAttribute("src", url);
  await expect(page.locator(".websitePane").locator("> :not(iframe)")).toHaveCount(0);
  const bar = await page.locator(".deviceBar").boundingBox();
  const frame = await page.locator(".websitePane iframe").boundingBox();
  assert(bar && frame && Math.abs(frame.y - bar.y - bar.height) < 1);
  assert(!page.url().includes("docs.example"));
  const orderDialog = page.getByRole("dialog", {name:"调整标签顺序"});
  async function manageTabs() {
    await settings.click();
    await page.getByRole("button", {name:"调整标签顺序"}).click();
    await expect(orderDialog).toBeVisible();
  }
  async function saveTabs() {
    await orderDialog.getByRole("button", {name:"保存", exact:true}).click();
    await expect(orderDialog).toHaveCount(0);
  }
  await manageTabs();
  await expect(orderDialog.locator(".tabVisibility")).toHaveCount(4);
  const moveWebsite = orderDialog.getByLabel("上移 团队文档");
  if (await orderDialog.locator("li").last().getByText("团队文档").count()) await moveWebsite.click();
  await moveWebsite.click();
  await orderDialog.getByLabel("上移 别人共享").click();
  await orderDialog.getByLabel("隐藏 办公电脑").click();
  await orderDialog.screenshot({path:join(tmpdir(),"codex-tab-settings-" + width + ".png")});
  assert(await orderDialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await saveTabs();
  await expect(tabs.locator("button").nth(1)).toHaveText("团队文档");
  await page.reload();
  await expect(tabs.locator("button").nth(1)).toHaveAttribute("aria-current", "page");
  await expect(tabs.locator(".deviceLabel")).toHaveText(["家用电脑", "团队文档", "别人共享"]);
  await manageTabs();
  await orderDialog.getByLabel("隐藏 团队文档").click();
  await orderDialog.getByLabel("隐藏 别人共享").click();
  await saveTabs();
  await expect(tabs.getByRole("button")).toHaveCount(1);
  await expect(tabs.getByRole("button")).toHaveAttribute("aria-current", "page");
  await manageTabs();
  await orderDialog.getByLabel("隐藏 家用电脑").click();
  await saveTabs();
  await expect(page.getByRole("heading", {name:"所有标签已隐藏"})).toBeVisible();
  await page.reload();
  await page.locator(".portalEmpty").getByRole("button", {name:"调整标签顺序"}).click();
  for (const label of ["家用电脑","办公电脑","团队文档","别人共享"])
    await orderDialog.getByLabel("显示 " + label).click();
  await saveTabs();
  await expect(tabs.locator(".deviceLabel")).toHaveText(["家用电脑","团队文档","别人共享","办公电脑"]);
  await manageTabs();
  await orderDialog.getByLabel("下移 别人共享").click();
  await saveTabs();
  await website.click();
  const guide = page.frameLocator('iframe[title="团队文档"]');
  await guide.getByRole("link").click();
  const input = guide.getByRole("textbox");
  await expect.poll(() => input.evaluate(el => el.ownerDocument.location.pathname)).toBe("/chapter");
  await input.fill("未提交的草稿");
  await input.evaluate(el => el.ownerDocument.defaultView!.scrollTo(0, 420));
  const loaded = requests;
  async function expectPreserved() {
    await expect(input).toHaveValue("未提交的草稿");
    await expect.poll(() => input.evaluate(el => el.ownerDocument.defaultView!.scrollY)).toBe(420);
    assert.equal(await input.evaluate(el => el.ownerDocument.location.pathname), "/chapter");
    assert.equal(requests, loaded);
  }
  async function expectFits() {
    await expect.poll(() => page.evaluate(() => {
      const frame = document.querySelector(".websitePane:not([hidden]) iframe")?.getBoundingClientRect();
      const header = document.querySelector(".deviceBar")!.getBoundingClientRect();
      return frame && Math.abs(frame.top - header.bottom) < 1 &&
        Math.abs(frame.width - innerWidth) < 1 && Math.abs(frame.bottom - innerHeight) < 1;
    })).toBe(true);
  }
  await tabs.getByRole("button", {name:/家用电脑/}).click();
  await expect(page.locator(".workspacePane .shell")).toBeVisible();
  await expect(page.locator(".websitePane")).toBeHidden();
  await page.goBack();
  await expectPreserved();
  if (width === 1360) {
    await settings.click();
    await page.getByRole("button", {name:"全屏", exact:true}).click();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  }
  await page.setViewportSize({width: width + 20, height:940});
  await expectFits();
  await expectPreserved();
  if (width === 1360) {
    await settings.click();
    await page.getByRole("button", {name:"退出全屏", exact:true}).click();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  }
  await page.setViewportSize({width, height:800});
  await expectFits();
  await expectPreserved();
  await settings.click();
  await page.getByRole("button", {name:"添加网址"}).click();
  await form.getByLabel("标题", {exact:true}).fill("第二个网址");
  await form.getByLabel("网址", {exact:true}).fill("docs.example.test/other");
  await add.click();
  const second = page.frameLocator('iframe[title="第二个网址"]').getByRole("textbox");
  await second.fill("第二份草稿");
  await website.click();
  await expect(input).toHaveValue("未提交的草稿");
  await expect(guide.getByRole("heading")).toBeVisible();
  await expect(second).toBeHidden();
  await tabs.getByRole("button", {name:"第二个网址"}).click();
  await expect(second).toHaveValue("第二份草稿");
  assert.equal(requests, loaded + 1);
  await settings.click();
  const currentSite = menu.getByRole("group", { name: "当前网址" });
  await expect(currentSite).toContainText("第二个网址");
  await expect(currentSite.getByRole("button")).toHaveText(["编辑网址"]);
  await expect(current).toHaveCount(0);
  await menu.screenshot({path:join(tmpdir(), "hub-website-settings-" + width + ".png")});
  await page.getByRole("button", {name:"编辑网址"}).click();
  await page.getByRole("button", {name:"移除",exact:true}).click();
  await page.getByRole("button", {name:"确认移除"}).click();
  await expect(page.locator('iframe[title="第二个网址"]')).toHaveCount(0);
  await website.click();
  await expect(input).toHaveValue("未提交的草稿");
  await settings.click();
  await page.getByRole("button", {name:"编辑网址"}).click();
  await expect(page.getByRole("link", {name:"新窗口打开"})).toHaveAttribute("href", url);
  await page.getByLabel("标题", {exact:true}).fill("项目说明");
  await page.getByLabel("网址", {exact:true}).fill("docs.example.test/help");
  await page.getByRole("button", {name:"保存修改"}).click();
  await expect(tabs.locator("button").nth(1)).toHaveText("项目说明");
  await expect(page.locator(".websitePane iframe")).toHaveAttribute("src","https://docs.example.test/help");
  await expect(page.frameLocator(".websitePane iframe").getByRole("heading")).toBeVisible();
  await page.screenshot({path:join(tmpdir(), "website-pane-" + width + ".png")});
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await settings.click();
  await page.getByRole("button", {name:"编辑网址"}).click();
  await page.getByRole("button", {name:"移除",exact:true}).click();
  await page.getByRole("button", {name:"确认移除"}).click();
  await expect(tabs.getByRole("button", {name:"项目说明"})).toHaveCount(0);
  await expect(page.locator(".websitePane")).toHaveCount(0);
  await expect(tabs.getByRole("button", {name:/家用电脑/})).toHaveAttribute("aria-current", "page");
  console.log("PASS website tab " + width + "px");
}

async function checkOwnPassword(page: Page, username: string, isAdmin: boolean) {
  const header = page.locator(isAdmin ? ".adminBar" : ".deviceBar");
  const settings = header.getByRole("button", { name: "设置", exact: true });
  const menu = page.getByRole("dialog", { name: "设置", exact: true });
  await settings.click();
  if (isAdmin) {
    await expect(menu.locator(".settingsContext")).toHaveCount(0);
    await menu.getByRole("button", { name: "English", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add user", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "中文", exact: true }).click();
  }
  await menu.getByRole("button", { name: "修改密码", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "修改密码", exact: true });
  const updated = randomUUID();
  await dialog.getByLabel("当前密码").fill(password + "wrong");
  await dialog.getByLabel("新密码", { exact: true }).fill(updated);
  await dialog.getByLabel("确认新密码").fill(updated + "different");
  await dialog.getByRole("button", { name: "保存新密码" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("两次输入的新密码不一致");
  await dialog.getByLabel("确认新密码").fill(updated);
  await dialog.getByRole("button", { name: "保存新密码" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("当前密码不正确");
  await dialog.getByLabel("当前密码").fill(password);
  await dialog.getByRole("button", { name: "保存新密码" }).click();
  await expect(dialog.getByRole("status")).toContainText("密码已修改");
  await dialog.getByRole("button", { name: "完成" }).click();
  await expect(menu).toBeVisible();
  await page.reload();
  await expect(settings).toBeVisible();
  await settings.click();
  await menu.getByRole("button", { name: "退出登录" }).click();
  await page.getByLabel("账号", {exact:true}).fill(username);
  await page.getByLabel("密码", {exact:true}).fill(password);
  await page.getByRole("button", {name:"登录",exact:true}).click();
  await expect(page.getByRole("alert")).toHaveText("账号或密码错误");
  await page.getByLabel("密码", {exact:true}).fill(updated);
  await page.getByRole("button", {name:"登录",exact:true}).click();
  await expect(settings).toBeVisible();
}
try {
  const manager = await store.createUser("manager", password, true);
  const adminPage = await browser.newPage();
  await adminPage.goto(origin + "?device=old-bookmark");
  await expect(adminPage).toHaveTitle("Codex Hub v" + clientVersion);
  await expect(adminPage.getByRole("heading", {name: "Codex Hub", exact: true})).toBeVisible();
  await expect(adminPage.locator(".loginPanel form")).toBeVisible();
  await expect(adminPage.locator(".loginPanel > p")).toHaveCount(0);
  await adminPage.getByLabel("账号", { exact: true }).fill(manager.name);
  await adminPage.getByLabel("密码", { exact: true }).fill(password);
  await adminPage.getByRole("button", { name: "登录", exact: true }).click();
  await expect(adminPage.getByRole("heading", { name: "用户管理" })).toBeVisible();
  await expect(adminPage.getByRole("button", { name: "添加Codex" })).toHaveCount(0);
  await adminPage.getByRole("button", { name: "新增用户" }).click();
  const createDialog = adminPage.getByRole("dialog", { name: "新增用户" });
  const heading = await createDialog.getByRole("heading").evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el.lastChild!);
    return range.getBoundingClientRect().toJSON() as DOMRect;
  });
  const card = (await createDialog.boundingBox())!;
  await adminPage.mouse.move(heading.x + 2, heading.y + heading.height / 2);
  await adminPage.mouse.down();
  await adminPage.mouse.move(heading.right - 1, heading.y + heading.height / 2, { steps: 8 });
  assert(await adminPage.evaluate(() => !!window.getSelection()?.toString()));
  await adminPage.mouse.move(card.x + card.width + 20, heading.y + heading.height / 2, { steps: 12 });
  await adminPage.mouse.up();
  await expect(createDialog).toBeVisible();
  await adminPage.mouse.click(card.x - 12, card.y - 12);
  await expect(createDialog).toHaveCount(0);
  await adminPage.getByRole("button", { name: "新增用户" }).click();
  await adminPage.keyboard.press("Escape");
  await expect(createDialog).toHaveCount(0);
  await adminPage.getByRole("button", { name: "新增用户" }).click();
  await adminPage.getByLabel("账号", { exact: true }).fill("member");
  await adminPage.getByLabel("密码", { exact: true }).fill(password);
  await adminPage.getByRole("button", { name: "创建账号" }).click();
  await expect(adminPage.getByText("member", { exact: true })).toBeVisible();
  const memberRow=adminPage.getByRole("row").filter({hasText:"member"});
  const accountPresence = memberRow.locator(".adminIdentity .adminPresence");
  await expect(accountPresence).toHaveText("离线");
  await expect(accountPresence).toHaveCSS("color", "rgb(159, 65, 56)");
  const agentCounts = memberRow.locator(".adminDevices");
  await expect(agentCounts.getByText("0 个", { exact: true })).toBeVisible();
  await expect(agentCounts.getByText("0 个在线", { exact: true })).toBeVisible();
  await expect(memberRow.locator('[data-label="最近登录"]')).toHaveText("暂无记录");
  const browserSession = await store.login("member", password);
  const updateUsers = () => adminPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const boundAgent = store.enroll(store.issue(browserSession.user.id).code, "Presence fixture");
  const readyAgent = connectDevice({...boundAgent, origin}, {codex:{
    status: () => ({ online: true, lastSync: Date.now(), revision: 1, tools: [], error: "" }),
    async request() { return new Response(null, { status: 404 }); },
  }});
  try {
    await expect.poll(() => relay.peers.get(boundAgent.id)?.tools.codex?.online).toBe(true);
    await updateUsers();
    await expect(agentCounts.getByText("1 个", { exact: true })).toBeVisible();
    await expect(agentCounts.getByText("1 个在线", { exact: true })).toBeVisible();
  } finally {
    readyAgent.close();
  }
  await expect.poll(() => relay.peers.has(boundAgent.id)).toBe(false);
  await updateUsers();
  await expect(agentCounts.getByText("0 个在线", { exact: true })).toBeVisible();
  await expect(accountPresence).toHaveText("在线");
  await expect(accountPresence).toHaveCSS("color", "rgb(33, 100, 70)");
  const loginTime = memberRow.locator("time");
  await expect(loginTime).toHaveText("刚刚");
  await expect(loginTime).toHaveAttribute("title", /\d/);
  const today = new Date(2026, 10, 27, 16);
  await adminPage.clock.setFixedTime(today);
  for (const [when, label] of [
    [new Date(2026, 10, 27, 15, 56), "4分钟前"],
    [new Date(2026, 10, 27, 13, 10), "2小时前"],
    [new Date(2026, 10, 26, 23, 59), "16小时前"],
    [new Date(2026, 10, 26, 16), "24小时前"],
    [new Date(2026, 10, 26, 15, 59), "昨天"],
    [new Date(2026, 10, 25, 12), "前天"],
    [new Date(2026, 10, 24, 16), /2026/],
  ] as const) {
    store.db.prepare("UPDATE users SET lastLogin=? WHERE name='member'").run(when.getTime());
    await updateUsers();
    await expect(loginTime).toHaveText(label);
  }
  await adminPage.clock.setFixedTime(new Date());
  store.logout(browserSession.token);
  await updateUsers();
  await expect(memberRow.getByText("离线", { exact: true })).toBeVisible();
  await memberRow.getByRole("button",{name:"重置密码"}).click();
  const reset=adminPage.getByRole("dialog");
  await reset.getByLabel("新密码",{exact:true}).fill(password+"changed");
  await reset.getByLabel("确认新密码").fill(password+"wrong");
  await reset.getByRole("button",{name:"保存新密码"}).click();
  await expect(reset.getByRole("alert")).toHaveText("两次输入的密码不一致");
  await reset.getByLabel("确认新密码").fill(password+"changed");
  await reset.getByRole("button",{name:"保存新密码"}).click();
  await expect(reset).toHaveCount(0);
  await adminPage.getByLabel("搜索账号").fill("mem");
  await expect(adminPage.getByRole("row").filter({hasText:"demo"})).toHaveCount(0);
  await adminPage.setViewportSize({width:390,height:844});
  await expect(memberRow.getByRole("button",{name:"删除"})).toBeVisible();
  await memberRow.getByRole("button",{name:"删除"}).click();
  await adminPage.getByRole("button",{name:"取消"}).click();
  await expect(memberRow).toBeVisible();
  await memberRow.getByRole("button",{name:"删除"}).click();
  await adminPage.getByRole("button",{name:"确认删除"}).click();
  await expect(memberRow).toHaveCount(0);
  await expect(adminPage.getByText("没有匹配的账号")).toBeVisible();
  if(await adminPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth)) throw Error("管理员页面超出移动屏幕");
  await checkOwnPassword(adminPage, manager.name, true);
  await adminPage.close();
  const shareRecipient = await store.createUser("collaborator", password);
  const ids: string[] = [];
  const writes: string[] = [];
  const sentGoals: string[] = [];
  const archiveRequests: string[] = [];
  const replies = [
    { question: "测试环境要开放给哪些设备？", answer: "允许测试网段，仍需账号认证。" },
    { question: "旧工作台如何处理？", answer: "保留历史记录。\n改为手动发布。" },
  ].map((row, index) => ({ ...row, questionItemId: JSON.stringify(["request_user_input_async", "call_test", index]) }));
  const replyItem = {
    id: "question-reply", role: "user", files: [],
    text: " <send_user_message_question_reply>\r\n" + JSON.stringify(replies) + "\r\n</send_user_message_question_reply>\n",
  };
  const packageFile = { id: "a".repeat(64), name: windowsPackage };
  const htmlFile = { id: "e".repeat(64), name: "index.html" };
  const reportFile = { id: "b".repeat(64), name: "汇总 01.pdf" };
  const sampleImage = { id: "d".repeat(64), name: "wheel-counter.png" };
  const richReply = [
    "![转盘截图](C:/Users/demo/.codex/visualizations/2026/12/18/" + threadId + "/wheel-counter.png)",
    "![外部图片](https://example.com/wheel-counter.png)",
    "[下载 Codex Hub Client v" + clientVersion + "](C:/Source/release/" + packageFile.name + ")",
    "[汇总报告](<file:///C:/reports/汇总%2001.pdf>) · [外部链接](https://example.com/" + packageFile.name + ")",
    "[本地同名甲](a/result.txt) · [本地同名乙](b/result.txt)",
    "| 功能 | 难度 | 预计工作量 |\n| --- | --- | ---: |\n| Codex CLI 接入 | 🟢 简单 | 1～2 天 |\n| Codex 桌面版 | 🟠 较难 | 3～5 天 |",
  ].join("\n\n");
  let liveText = "", delayedReads = 0, inFlight = 0, maxInFlight = 0;
  let homeStatus = "idle", liveTurn = "live-turn", supportsAppend = false;
  let readState: {unread:boolean; revision:string} | undefined;
  const readChanges: string[] = [];
  let homeFlags: string[] = [];
  let visitorQuestion = "", visitorStatus = "inProgress";
  const visitorAnswers: string[] = [];
  const sharedMessages: { id: string; role: "user"; text: string; files: [] }[] = [];
  let desktopGoal = "";
  let homeGoal = "";
  let goalTask = false;
  let desktopApproval = false;
  let promptCount = 0;
  let planToken = "";
  let proposal = "", proposalHistory = false;
  const revisions: {mode: string; prompt: string; attachments?: string[]}[] = [];
  const executions: {id: string; planTurn: string}[] = [];
  const planReplies: {token:string; answers:Record<string,string>}[] = [];
  const answerMessages: {action: string; threadId: string; prompt: string}[] = [];
  let promptsFinished = false;
  let activeApproval: CodexApproval | undefined;
  const approvalDecisions: unknown[] = [];
  let modelWaiting = false, liveIssue: TurnIssue | undefined;
  const notices = [{ id: 1, thread: threadId, turn: "past", state: "任务完成", created: Date.now() }];
  let warmRead: Promise<void> | undefined;

  let gate: Promise<void> | undefined;

  const englishScreenshots = process.env.DOCS_SCREENSHOTS === "en";
  for (const name of ["家用电脑", "办公电脑"]) {
    const displayName = englishScreenshots ? (name === "家用电脑" ? "Home" : "Office") : name;
    const registration = store.enroll(store.issue(owner.id).code, displayName);
    ids.push(registration.id);
    const thread = {
      id: threadId,
      projectId,
      title: englishScreenshots ? "Review login flow" : name + "会话",
      status: { type: "idle" },
      pinned: 0,
      updatedAt: Date.now(),
    };
    const exampleChats = englishScreenshots ? ["Fix mobile layout", "Run checkout tests"].map((title, i) => ({
      ...thread, title, id: randomUUID(), pinned: null, updatedAt: thread.updatedAt - (i + 1) * 900000,
    })) : [];
    agents.push(
      connectDevice(
        { ...registration, origin },
        {
          codex: {
            status: () => ({
              online: true,
              lastSync: Date.now(),
              tools: name === "家用电脑" ? ["web_plan_mode", "web_thread_goal", "web_goal_mode", "web_codex_shares", codexApprovalCapability,
                ...(supportsAppend ? ["web_send_while_running"] : [])] : (desktopApproval && activeApproval ? [codexApprovalCapability] : []),
              revision: 1,
              error: "",
            }),
            request: async ({ path, method }, transfer) => {
              if (name === "家用电脑" && path === "read-state/" + threadId && method === "POST") {
                const chunks: Buffer[] = [];
                for await (const chunk of transfer.input) chunks.push(chunk);
                const {revision} = JSON.parse(Buffer.concat(chunks).toString());
                readChanges.push(revision);
                if (revision !== readState?.revision) return Response.json({}, {status:409});
                readState = { unread:false, revision:"read-from-web" };
                return Response.json(readState);
              }
              if (path === "previews/" + sampleImage.id)
                return new Response(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmQAAAABJRU5ErkJggg==", "base64"),
                  { headers: { "content-type": "image/png" } });
              if (path === "threads/" + threadId + "/share/files/" + htmlFile.id)
                return new Response("<h1>shared</h1>", { headers: {
                  "content-type": "application/octet-stream",
                  "content-disposition": "attachment; filename=index.html",
                } });
              if (path === "files/" + packageFile.id)
                return new Response(name + "下载样本", { headers: {
                  "content-type": "application/octet-stream",
                  "content-disposition": "attachment; filename=" + packageFile.name,
                } });
              if (path === "approvals/" + threadId) {
                if (method === "GET") return Response.json({ approvals: activeApproval ? [activeApproval] : [] });
                const chunks: Buffer[] = [];
                for await (const chunk of transfer.input) chunks.push(Buffer.from(chunk));
                approvalDecisions.push(JSON.parse(Buffer.concat(chunks).toString()));
                activeApproval = undefined;
                return Response.json({ ok: true });
              }
              if (path === `threads/${threadId}/share`) return Response.json({ title: "独立共享会话", canSend: true });
              if (path.startsWith(`threads/${threadId}/share/history`))
                return Response.json({ title: "独立共享会话", attention: visitorQuestion ? null : undefined, turns: homeFlags.length ? [{ id: liveTurn, status: visitorStatus, items: sharedMessages }] :
                  [{id:"answered",status:"completed",items:[replyItem, {
                    id:"output", role:"assistant", files:[htmlFile], text:"**[下载 index.html](</C:/demo/outputs/index.html>)**",
                  }]}],
                  nextCursor: null });
              const pendingThread = name === "家用电脑" && homeFlags.length > 0 ?
                { ...thread, status: { type: "active", activeFlags: homeFlags } } : undefined;
              if (path === "actions") {
                const chunks: Buffer[] = [];
                for await (const chunk of transfer.input) chunks.push(chunk);
                const action = JSON.parse(Buffer.concat(chunks).toString());
                writes.push(action.id);
                if (name === "家用电脑" && ["goalPause", "goalResume"].includes(action.action)) {
                  assert.equal(action.threadId, threadId);
                  homeGoal = action.action === "goalPause" ? "paused" : "active";
                  goalTask = homeGoal === "active";
                  return Response.json({state:"confirmed", threadId, message:"已同步"});
                }
                if (proposal && action.action === "send") {
                  revisions.push({mode:action.mode, prompt:action.prompt, attachments:action.attachments});
                  proposal = randomUUID();
                  return Response.json({state:"confirmed", threadId, message:"已同步"});
                }
                if (action.action === "executePlan") {
                  executions.push({id:action.id, planTurn:action.planTurn});
                  proposalHistory = true;
                  return Response.json({state:"confirmed", threadId, message:"已同步"});
                }
                if (action.mode === "goal") {
                  assert.equal(action.action, "send");
                  assert.equal(action.threadId, threadId);
                  sentGoals.push(action.prompt);
                  return Response.json({ state: "confirmed", threadId, message: "已同步" });
                }
                if (name === "办公电脑" && action.action === "answer") {
                  planReplies.push({ token: action.token, answers: action.answers });
                  planToken = "";
                  return Response.json({state:"confirmed", threadId, message:"已同步"});
                }
                if (name === "办公电脑" && promptCount) {
                  answerMessages.push(action);
                  return Response.json({state:"pending", threadId});
                }

                await gate;
                if (visitorQuestion && action.prompt?.includes(visitorQuestion)) {
                  assert.equal(action.threadId,threadId);
                  visitorAnswers.push(action.prompt);
                }
                if (action.prompt === "从单条共享会话发送")
                  sharedMessages.push({ id: action.id, role: "user", text: action.prompt, files: [] });
                return Response.json({ state: "confirmed", threadId, message: "已同步" });
              }
              if (path.startsWith("actions/"))
                return Response.json({
                  state: writes.includes(path.slice(8))
                    ? "confirmed"
                    : "pending",
                  threadId,
                  message: writes.includes(path.slice(8)) ? "已同步" : "等待桌面回读",
                });
              if (path === "uploads") {
                const chunks: Buffer[] = [];
                for await (const chunk of transfer.input) chunks.push(Buffer.from(chunk));
                const body = Buffer.concat(chunks);
                const name = /filename="([^"]+)"/.exec(body.toString("latin1"))?.[1];
                if (name === "image.png") assert(body.includes(Buffer.from("89504e470d0a1a0a", "hex")));
                return Response.json({ id: randomUUID(), name });
              }
              if (path === "projects")
                return Response.json({
                  projects: [
                    { projectId, label: englishScreenshots ? "Web app" : name + "项目", path: "C:/test" },
                  ],
                });
              if (path.startsWith("threads?")) {
                if (!path.includes("archived=true")) return Response.json({ threads: [
                  pendingThread ?? { ...thread, readState: name === "家用电脑" ? readState : undefined,
                    status: name === "家用电脑" ? homeStatus : { type: "idle" } },
                  ...exampleChats,
                ], nextCursor: null });
                archiveRequests.push(path);
                const second = path.includes("cursor=next");
                return Response.json({ threads: [{ ...thread, id: second ? "archived2" : "archived1",
                  archived: true, title: second ? "归档第二页" : "归档第一页" }], nextCursor: second ? null : "next" });
              }
              if (path.split("?")[0] === "threads/" + threadId) {
                if (name === "家用电脑" && homeGoal)
                  return Response.json({thread:{...thread,status:{type:goalTask ? "active" : "idle"}},
                    turns:goalTask ? [] : [{id:"prior-plan",status:"completed",items:[
                      {id:"plan",role:"assistant",proposedPlan:true,text:"# 旧计划",files:[]}
                    ]}], nextCursor:null, goal:{
                    objective:"核对所有平台的登录状态，逐项验证移动端的显示效果和长文本换行",
                    status:homeGoal, tokensUsed:12345, tokenBudget:50000, timeUsedSeconds:3661,
                  }});
                if (name === "家用电脑" && proposal) {
                  const turn = {id:proposal, status:"completed", items:[{id:"proposed", role:"assistant",
                    proposedPlan:true, text:"# 移动端布局调整\n\n优化竖屏下的阅读体验。\n\n1. 调整布局\n2. 验证交互", files:[]}]};
                  return Response.json({thread, mode:proposalHistory ? "default" : "plan", nextCursor:null,
                    turns:proposalHistory ? [{id:"after-plan",status:"completed",items:[]},turn] : [turn]});
                }
                if (pendingThread) return Response.json({ thread: pendingThread,
                  desktopQuestions: visitorQuestion ? [{title:visitorQuestion,options:["甲","乙"]}] : undefined, turns: [{ id: liveTurn, status: visitorStatus, items: [] }], nextCursor: null });
                if (name === "办公电脑" && desktopApproval)
                  return Response.json({ thread: { ...thread, status: { type: "active", activeFlags: ["waitingOnApproval"] } },
                    turns: [{ id: liveTurn, status: "inProgress", items: [] }], nextCursor: null });
                if (name === "办公电脑" && planToken)
                  return Response.json({thread, turns:[{id:liveTurn, status:"inProgress", items:[]}], nextCursor:null,
                    questions:[{token:planToken, threadId, turnId:liveTurn, questions:[
                      {id:"view", header:"视图", question:"看板怎样展示？", options:[
                        {label:"全屏", description:"展示全部内容"}, {label:"紧凑", description:"适合小屏"}]},
                      {id:"note", header:"备注", question:"补充说明", isOther:true},
                    ]}]});
                if (name === "办公电脑" && promptCount)
                  return Response.json({ thread: promptsFinished ? thread : { ...thread, status: { type: "active", activeFlags: [] }, attention: "input" },
                    turns: [{ id: liveTurn, status:promptsFinished ? "completed" : "inProgress", items: [] }], nextCursor: null,
                    desktopQuestions: ["第一题", "第二题"].slice(0, promptCount).map(title => ({ title, options:["甲","乙","丙"] })) });
                if (name === "办公电脑" && desktopGoal)
                  return Response.json({ thread, turns: [], nextCursor: null, goal: {
                    objective: "检查桌面目标", status: desktopGoal, tokensUsed: 250, tokenBudget: 500, timeUsedSeconds: 75,
                  } });
                if (name !== "家用电脑" || (!liveText && !modelWaiting && !liveIssue))
                  return Response.json({ thread, turns: [], nextCursor: null });
                const text = liveText;
                delayedReads++;
                maxInFlight = Math.max(maxInFlight, ++inFlight);
                try {
                  await warmRead;
                  await new Promise(r => setTimeout(r, 700));
                  const status = ["completed", "failed"].includes(homeStatus) ? homeStatus : "inProgress";
                  return Response.json({ thread: { ...thread, readState }, turns: [{ id: liveTurn, status, issue: liveIssue,
                    startedAt: modelWaiting ? Math.floor(Date.now() / 1000) - 35 : undefined,
                    items: text ? [{ id: "live-item", role: "assistant", text, files: [] }] : [] }], nextCursor: null });
                } finally { inFlight--; }
              }
              if (path === "models")
                return Response.json({ models: [], fields: {} });
              if (path === "usage")
                return Response.json({ buckets: [], updatedAt: Date.now() });
              if (path === "notifications")
                return Response.json({ events: name === "家用电脑" ? notices : [] });
              return Response.json({ error: "unknown" }, { status: 404 });
            },
          },
        },
      ),
    );
  }
  for (const width of englishScreenshots ? [1360, 480] : [1360, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: englishScreenshots && width === 480 ? 850 : 800 }, hasTouch: width < 761 });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.getByRole("button", { name: "English", exact: true }).click();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    if (englishScreenshots) {
      await page.getByLabel("Username", { exact: true }).fill(owner.name);
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.locator(".listRow").filter({ hasText: "Review login flow" }).first()).toBeVisible();
      await expect(page.locator("body")).not.toContainText(/\p{Script=Han}/u);
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.screenshot({ path: join("docs/screenshots", width === 1360 ? "dashboard.en.png" : "mobile.en.png"), animations: "disabled" });
      await page.close();
      console.log("PASS English screenshot " + width + "px");
      continue;
    }
    await page.getByRole("button", { name: "中文", exact: true }).click();
    const brand = page.locator(".loginBrand");
    if (process.env.DOCS_SCREENSHOTS === "1" && width === 1360) {
      await page.getByLabel("账号",{exact:true}).waitFor();
      await page.screenshot({path:join("docs/screenshots","login.png")});
    }
    await expect(brand.getByRole("heading", { name: "Codex Hub" })).toBeVisible();
    const logo = await brand.locator("img").boundingBox();
    const title = await brand.getByRole("heading").boundingBox();
    assert(logo && title && logo.x + logo.width <= title.x);
    assert(Math.abs(logo.y + logo.height / 2 - title.y - title.height / 2) < 2);
    assert(title.x + title.width <= width);
    await page.getByLabel("账号", { exact: true }).fill(owner.name);
    await page.getByLabel("密码", { exact: true }).fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await checkWebsite(page, width);
    await expect(page).toHaveTitle("Codex Hub v" + clientVersion);
    if (process.env.DOCS_SCREENSHOTS === "1" && width !== 390) {
      await expect(page.locator(".workspacePane .shell")).toBeVisible();
      await page.screenshot({path:join("docs/screenshots",width === 1360 ? "dashboard.png" : "mobile.png")});
    }
    await page.context().grantPermissions(["notifications"], {origin});
    await page.evaluate(keys => {
      const proto = PushManager.prototype;
      Object.defineProperty(proto, "subscribe", { value: async () => ({
        toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/test", keys })
      }) });
      Object.defineProperty(proto, "getSubscription", { value: async () => null });
    }, { auth:randomBytes(16).toString("base64url"), p256dh:createECDH("prime256v1").generateKeys().toString("base64url") });
    await page.locator(".deviceBar").getByRole("button",{name:"设置",exact:true}).click();
    await page.getByRole("button",{name:"消息通知"}).click();
    const pushDialog = page.getByRole("dialog",{name:"消息通知"});
    const master = pushDialog.getByRole("switch",{name:"系统通知"});
    await master.click();
    await expect(master).toBeChecked();
    await expect(pushDialog.getByRole("switch")).toHaveCount(5);
    const failedPush = pushDialog.getByRole("switch",{name:"任务失败"});
    await failedPush.click();
    await expect(failedPush).not.toBeChecked();
    await pushDialog.getByRole("button",{name:"发送测试通知"}).click();
    await expect(pushDialog.getByRole("status")).toContainText("测试通知已发送");
    assert(await pushDialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    if (process.env.PUSH_SCREENSHOT_DIR)
      await pushDialog.screenshot({path:join(process.env.PUSH_SCREENSHOT_DIR,"push-"+width+".png")});
    await master.click();
    await expect(master).not.toBeChecked();
    await pushDialog.getByRole("button",{name:"关闭"}).click();
    await page.getByRole("dialog",{name:"设置",exact:true}).getByRole("button",{name:"关闭"}).click();
    const select = (name: string) =>
      page
        .locator(".deviceTabs")
        .getByRole("button", { name: new RegExp(name) })
        .click();
    const draft = page.getByLabel("消息", { exact: true });
    for (const [i, name] of ["家用电脑", "办公电脑"].entries()) {
      await select(name);
      await page
        .locator(".listRow")
        .filter({ hasText: name + "会话" })
        .first()
        .click();
      await expect(page.locator(".chatTitle")).toHaveText(name + "会话");
      if (i === 0) {
        const add = page.getByRole("button", {name:"添加附件或选择模式"});
        const tools = page.getByRole("group", {name:"消息工具"});
        const beforeGoal = writes.length;
        await add.click();
        await expect(tools.getByRole("button")).toHaveText(["附件", "计划模式", "目标模式"]);
        const chooser = page.waitForEvent("filechooser");
        await tools.getByRole("button", {name:"附件"}).click();
        await (await chooser).setFiles([]);
        await expect(tools).toHaveCount(0);
        await draft.fill("keep my draft");
        await add.click();
        await tools.getByRole("button", {name:"计划模式"}).click();
        await expect(page.locator(".composeMode")).toHaveText("计划模式");
        await add.click();
        await expect(tools.getByRole("button", {name:"计划模式"})).toHaveAttribute("aria-pressed", "true");
        await tools.getByRole("button", {name:"目标模式"}).click();
        await expect(page.locator(".composeMode")).toHaveText("目标模式");
        await page.getByRole("button", {name:"关闭目标模式"}).click();
        await expect(page.locator(".composeMode")).toHaveCount(0);
        await expect(draft).toHaveValue("keep my draft");
        await add.click();
        await tools.getByRole("button", {name:"目标模式"}).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page.getByRole("button", {name:"设置目标"})).toHaveCount(0);
        await expect(draft).toHaveAttribute("placeholder", /输入目标/);
        await draft.fill("goal from composer " + width);
        assert.equal(writes.length, beforeGoal);
        await page.getByRole("button", { name:"发送消息", exact:true }).click();
        await expect.poll(() => sentGoals.at(-1)).toBe("goal from composer " + width);
        await expect(draft).toHaveValue("");
        assert.equal(writes.length, beforeGoal + 1);
        await draft.fill("保留草稿");
        homeGoal = "active";
        agents[i].announce();
        const goalStrip = page.locator("footer .goalStrip");
        await expect(goalStrip).toContainText("等待启动");
        await expect(page.locator(".planDecision")).toHaveCount(0);
        await expect(draft).toBeVisible();
        assert.equal(writes.length, beforeGoal + 1);
        await goalStrip.getByRole("button", {name:"重新激活目标", exact:true}).click();
        await expect(goalStrip).toContainText("进行中的目标");
        assert.equal(writes.length, beforeGoal + 2);
        await expect(goalStrip).toContainText("01:01:01");
        assert(await goalStrip.evaluate(el => el.scrollWidth <= el.clientWidth));
        await goalStrip.getByRole("button", {name:"暂停目标", exact:true}).click();
        await expect(goalStrip).toContainText("已暂停的目标");
        await goalStrip.getByRole("button", {name:"继续目标", exact:true}).click();
        await expect(goalStrip).toContainText("进行中的目标");
        await expect(draft).toHaveValue("保留草稿");
        homeGoal = "complete";
        goalTask = false;
        agents[i].announce();
        await expect(goalStrip).toContainText("已达成目标");
        await expect(goalStrip.locator(".goalControl")).toHaveCount(0);
        homeGoal = "";
        agents[i].announce();
        await expect(goalStrip).toHaveCount(0);
        const beforeExecute = executions.length;
        await draft.fill("独立聊天草稿");
        proposal = randomUUID();
        agents[i].announce();
        const result = page.locator(".planResult");
        const decision = page.locator(".planDecision");
        await expect(decision).toContainText("实施此计划？");
        await expect(result.locator("h1")).toHaveText("移动端布局调整");
        await result.locator(".planToggle").click();
        await expect(result.locator(".message")).toBeHidden();
        await result.getByRole("button", {name:"打开计划"}).click();
        const reader = page.getByRole("dialog", {name:"计划",exact:true});
        await expect(reader).toContainText("验证交互");
        await reader.getByRole("button", {name:"关闭"}).click();
        await result.locator(".planToggle").click();
        assert(await result.evaluate(el => el.scrollWidth <= el.clientWidth));
        assert(await decision.evaluate(el => el.scrollWidth <= el.clientWidth));
        const download = page.waitForEvent("download");
        await result.getByRole("button", {name:"下载计划"}).click();
        assert.equal((await download).suggestedFilename(), "plan.md");
        const beforeRevise = revisions.length;
        const revise = decision.getByRole("radio",{name:/不，告诉/});
        const feedback = decision.getByRole("textbox",{name:"调整意见"});
        const submitFeedback = decision.getByRole("button",{name:"发送调整意见"});
        await revise.check();
        await expect(feedback).toBeFocused();
        await expect(draft).toBeHidden();
        await feedback.fill("  ");
        await expect(submitFeedback).toBeDisabled();
        await feedback.fill("保留我的调整建议");
        await decision.getByRole("radio",{name:/是，实施/}).check();
        await expect(feedback).toBeHidden();
        await revise.check();
        await expect(feedback).toHaveValue("保留我的调整建议");
        await decision.getByRole("button",{name:"关闭", exact:true}).click();
        await expect(draft).toHaveValue("独立聊天草稿");
        await page.locator(".planReopen").click();
        await expect(feedback).toHaveValue("保留我的调整建议");
        await submitFeedback.click();
        await expect(decision.getByRole("button", {name:"实施计划",exact:true})).toBeEnabled();
        assert.deepEqual(revisions.slice(beforeRevise), [{mode:"plan", prompt:"保留我的调整建议", attachments:undefined}]);
        const planId = proposal;
        assert.equal(executions.length, beforeExecute);
        await decision.getByRole("button", {name:"实施计划",exact:true}).click();
        await expect(decision).toHaveCount(0);
        await expect(result).toBeVisible();
        await expect(draft).toHaveValue("独立聊天草稿");
        await expect(page.locator(".composeMode")).toHaveCount(0);
        assert.deepEqual(executions.slice(beforeExecute), [{id:planId, planTurn:planId}]);
        proposal = "";
        proposalHistory = false;
        agents[i].announce();
        await expect(result).toHaveCount(0);
        await draft.fill("");
        await add.click();
        await tools.getByRole("button", {name:"计划模式"}).click();
      } else {
        await expect(page.locator(".composeMode")).toHaveCount(0);
        await expect(page.getByRole("button", {name:"设置目标"})).toHaveCount(0);
        const syncGoal = async (status: string) => {
          desktopGoal = status;
          agents[i].announce();
        };
        desktopApproval = true;
        await syncGoal("");
        const help = page.getByRole("button", { name: "如何在手机审批" });
        await expect(help).toBeVisible({timeout:8000});
        await help.click();
        const guide = page.getByRole("dialog", {name:"在手机上处理审批"});
        await expect(guide.locator("bdi")).toHaveText(["办公电脑","办公电脑会话"]);
        await expect(guide.getByRole("button",{name:"复制会话标题"})).toBeVisible();
        await guide.locator("summary").click();
        await expect(guide.getByRole("link")).toHaveAttribute("href", "https://learn.chatgpt.com/docs/remote-connections");
        assert(await guide.evaluate(el => el.scrollWidth <= el.clientWidth));
        await expect(page.locator(".codexApprovalCard")).toHaveCount(0);
        activeApproval = { token:randomUUID(), kind:"files", command:"*** Update File: test.txt", cwd:"C:/test",
          expiresAt:Date.now()+90000, canAllow:true, canDeny:true, submitted:false };
        agents[i].announce();
        await expect(guide).toHaveCount(0, {timeout:8000});
        const card = page.locator(".codexApprovalCard");
        await expect(card).toContainText("*** Update File: test.txt");
        await expect(card.getByRole("button", {name:"允许一次"})).toBeVisible();
        await expect(card.getByRole("button", {name:"拒绝"})).toBeVisible();
        await expect(card.locator("time")).toBeVisible();
        assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth));
        await expect(card.locator(".approvalCommand pre")).toHaveText("*** Update File: test.txt");
        activeApproval = undefined;
        agents[i].announce();
        await expect(card).toHaveCount(0);
        await expect(help).toBeVisible();
        desktopApproval = false;
        await page.evaluate(() => {
          document.dispatchEvent(new Event("freeze"));
          document.dispatchEvent(new Event("resume"));
        });
        await expect(guide).toHaveCount(0, {timeout:8000});
        await expect(help).toHaveCount(0);
        await syncGoal("active");
        await expect(page.locator("footer .goalStrip")).toContainText("检查桌面目标");
        await expect(page.locator(".goalControl")).toHaveCount(0);
        await page.getByRole("button", { name: "会话目标 · 等待启动" }).click();
        const goalDialog = page.getByRole("dialog", {name:"会话目标"});
        await expect(goalDialog).toContainText("检查桌面目标");
        await expect(goalDialog).toContainText("250 / 500");
        await expect(goalDialog.locator("progress")).toHaveAttribute("value", "250");
        await expect(goalDialog).toContainText("50%");
        await expect(goalDialog).toContainText("1 分钟 15 秒");
        await expect(goalDialog.getByRole("button")).toHaveCount(1);
        await syncGoal("paused");
        await expect(goalDialog).toContainText("已暂停");
        await syncGoal("");
        await expect(page.locator(".goalButton")).toHaveCount(0);
        await expect(goalDialog).toHaveCount(0);
        promptCount = 2;
        await syncGoal("");
        const prompts = page.locator(".desktopQuestions");
        await expect(prompts).toContainText("已答 0/2");
        await expect(prompts.locator("legend")).toContainText("第一题");
        await expect(prompts.getByRole("radio")).toHaveCount(3);
        await expect(page.locator(".codexAttentionNotice")).toHaveCount(0);
        await draft.fill("保留输入框草稿");
        await expect(prompts.getByText("下一题")).toBeDisabled();
        await prompts.getByText("甲").click();
        assert(await prompts.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth));
        await expect(prompts.locator(".questionOption:has(input:checked)")).toHaveText("甲");
        await prompts.getByText("下一题").click();
        await expect(prompts.locator("legend")).toContainText("第二题");
        await prompts.locator("textarea").fill("我的回答");
        await prompts.getByText("上一题").click();
        await expect(prompts.getByRole("radio", {name:"甲"})).toBeChecked();
        await prompts.getByText("下一题").click();
        await expect(prompts.locator("textarea")).toHaveValue("我的回答");
        await prompts.locator("summary").click();
        await expect(prompts.locator(".desktopQuestionList")).toBeHidden();
        await prompts.locator("summary").click();
        await expect(prompts).toContainText("已答 2/2");
        const previousAnswers = answerMessages.length;
        await prompts.getByRole("button", {name:"发送回答"}).click();
        await expect(prompts).toContainText("回答已发送到会话");
        await expect(prompts.locator(".desktopQuestionList")).toBeHidden();
        await expect(draft).toHaveValue("保留输入框草稿");
        assert.equal(answerMessages.length, previousAnswers + 1);
        assert.deepEqual([answerMessages.at(-1)?.action, answerMessages.at(-1)?.threadId, answerMessages.at(-1)?.prompt],
          ["send", threadId, "1. 第一题\n回答：甲\n\n2. 第二题\n回答：我的回答"]);
        promptCount = 1;
        await syncGoal("");
        await expect(prompts).toContainText("已答 0/1");
        await expect(prompts.getByRole("radio")).toHaveCount(3);
        promptsFinished = true;
        await syncGoal("");
        await expect(prompts).toContainText("开启新一轮对话");
        await expect(prompts.locator(".desktopQuestionList")).toBeVisible();
        await prompts.locator("summary").click();
        await expect(prompts.locator(".desktopQuestionList")).toBeHidden();
        await prompts.locator("summary").click();
        await prompts.getByText("乙").click();
        await prompts.getByRole("button", {name:"发送回答"}).click();
        await expect(prompts).toContainText("回答已发送到会话");
        assert.equal(answerMessages.length, previousAnswers + 2);
        assert.equal(answerMessages.at(-1)?.prompt, "1. 第一题\n回答：乙");
        promptsFinished = false;
        promptCount = 0;
        await syncGoal("");
        await expect(prompts).toHaveCount(0);
        const token = planToken = randomUUID();
        const beforePlan = planReplies.length;
        await syncGoal("");
        const plan = page.locator(".planQuestions");
        await expect(plan.locator("legend")).toContainText("1 / 2");
        await expect(plan.locator("fieldset")).toHaveCount(1);
        await expect(plan).not.toContainText("补充说明");
        await expect(page.locator(".codexAttentionNotice")).toHaveCount(0);
        await expect(plan.getByText("下一题")).toBeDisabled();
        await plan.getByRole("radio", {name:/紧凑 适合小屏/}).check();
        await plan.getByText("下一题").click();
        await expect(plan.locator("legend")).toContainText("2 / 2");
        await expect(plan.getByText("提交回答")).toBeDisabled();
        await plan.getByRole("textbox").fill("保留备注");
        await plan.getByText("上一题").click();
        await expect(plan.getByRole("radio", {name:/紧凑/})).toBeChecked();
        await plan.getByRole("radio", {name:/全屏/}).check();
        await plan.getByText("下一题").click();
        await expect(plan.getByRole("textbox")).toHaveValue("保留备注");
        await expect(plan).toContainText("已答 2/2");
        assert.equal(planReplies.length, beforePlan);
        assert(await plan.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth));
        await plan.getByText("提交回答").click();
        await expect(plan).toHaveCount(0);
        assert.deepEqual(planReplies.slice(beforePlan), [{token, answers:{view:"全屏", note:"保留备注"}}]);
        await expect(draft).toHaveValue("保留输入框草稿");
      }
      await draft.fill(name + "草稿");
      if (!page.url().includes(ids[i])) throw Error("设备地址不正确");
    }
    await select("家用电脑");
    await expect(draft).toHaveValue("家用电脑草稿");
    await expect(page.locator(".composeMode")).toHaveText("计划模式");
    await expect(page.locator(".chatTitle")).toHaveText("家用电脑会话");
    if (width === 390) {
      const before = page.url();
      const shell = page.locator(".portalShell");
      const reads: string[] = [];
      function capture(request: { url(): string }) {
        const path = new URL(request.url()).pathname;
        if (path === "/api/devices" || path.includes("/tools/codex/")) reads.push(path);
      }
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {configurable:true, value:"hidden"});
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pagehide"));
      });
      await page.waitForTimeout(300);
      page.on("request", capture);
      await page.waitForTimeout(4300);
      assert.deepEqual(reads, []);
      await page.evaluate(() => {
        Reflect.deleteProperty(document, "visibilityState");
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pageshow"));
      });
      await expect.poll(() => reads.some(path => path.includes("/threads/")) &&
        reads.includes("/api/devices") && reads.some(path => path.endsWith("/events")), {timeout:2000}).toBe(true);
      assert.equal(reads.filter(path => path.endsWith("/events")).length, 1);
      page.off("request", capture);
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      await page.waitForTimeout(1000);
      await expect(shell).toHaveAttribute("data-reconnecting", "false");
      const stream = page.waitForRequest("**/tools/codex/events", {timeout:3000});
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await stream;
      await expect(draft).toHaveValue("家用电脑草稿");
      assert.equal(page.url(), before);
      await expect(shell).toHaveAttribute("data-reconnecting", "false");
    }
    if (width === 1360) {
      const homeBadge = page.locator(".deviceTabs button").filter({ hasText: "家用电脑" }).locator(".deviceStatus");
      const officeBadge = page.locator(".deviceTabs button").filter({ hasText: "办公电脑" }).locator(".deviceStatus");
      const shell = page.locator(".portalShell");
      await expect(homeBadge).toHaveText("在线");
      await expect(shell).toHaveAttribute("data-reconnecting", "false");
      const threadRequest = "**/tools/codex/threads/" + threadId + "?view=recent*";
      await page.route(threadRequest, route => route.fulfill({ status: 502, contentType: "text/html", body: "<p>Temporary upstream error</p>" }));
      try {
        await expect(homeBadge).toHaveText("重连中", {timeout:9000});
        await expect(homeBadge).toHaveAttribute("data-tone", "waiting");
        await expect(shell).toHaveAttribute("data-reconnecting", "true");
        assert.deepEqual(await shell.evaluate(el => {
          const style = getComputedStyle(el, "::after");
          return [style.position, style.borderTopWidth, style.borderTopColor, style.pointerEvents];
        }), ["fixed", "3px", "rgb(245, 163, 66)", "none"]);
        await expect(officeBadge).toHaveText("在线");
        await expect(page.locator(".toast, .portalAlert")).toHaveCount(0);
        await expect(draft).toHaveValue("家用电脑草稿");
      } finally {
        await page.unroute(threadRequest);
      }
      await expect(homeBadge).toHaveText("在线");
      await expect(shell).toHaveAttribute("data-reconnecting", "false");
      await page.route("**/api/devices", route => route.abort("internetdisconnected"));
      try {
        await expect(homeBadge).toHaveText("重连中", {timeout:9000});
        await expect(officeBadge).toHaveText("重连中");
        await expect(shell).toHaveAttribute("data-reconnecting", "true");
        await expect(page.locator(".toast, .portalAlert")).toHaveCount(0);
        await expect(homeBadge).toHaveText("连接异常", {timeout:15000});
        await expect(homeBadge).toHaveAttribute("data-tone", "offline");
        await expect(draft).toHaveValue("家用电脑草稿");
        const reloaded = page.waitForRequest("**/tools/codex/events", {timeout:3000});
        await page.getByRole("button",{name:"连接异常，立即重试"}).click();
        await reloaded;
      } finally {
        await page.unroute("**/api/devices");
      }
      await expect(homeBadge).toHaveAttribute("data-tone", "ready");
      await expect(officeBadge).toHaveAttribute("data-tone", "ready");
      await page.route("**/api/devices", async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.devices = data.devices.map((d: { id: string }) =>
          d.id === ids[1] ? { ...d, connected: false, ready: false } : d);
        await route.fulfill({ response, json: data });
      });
      try {
        await expect(officeBadge).toHaveText("离线");
        await expect(officeBadge).toHaveAttribute("data-tone", "offline");
        await expect(homeBadge).toHaveText("在线");
        await expect(shell).toHaveAttribute("data-reconnecting", "false");
      } finally {
        await page.unroute("**/api/devices");
      }
      await expect(officeBadge).toHaveText("在线");
    }
    await page
      .locator("input[type=file]")
      .setInputFiles({
        name: "draft.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("test draft attachment"),
      });
    await expect(page.locator(".chips")).toContainText("draft.txt");
    await draft.evaluate(el => {
      const data = new DataTransfer();
      data.items.add(new File(["spec"], "three_js.md", {type:"text/markdown"}));
      data.items.add(new File(["sample"], "report.PDF", {type:"application/pdf"}));
      data.items.add(new File(["skip"], "skip.exe"));
      el.dispatchEvent(new ClipboardEvent("paste", {clipboardData:data, bubbles:true, cancelable:true}));
    });
    const fileNames = page.locator(".chips .draftFileName");
    await expect(fileNames).toHaveText(["draft.txt", "three_js.md", "report.PDF"]);
    await expect(page.locator(".chips .fileGlyph")).toHaveText(["TXT", "MD", "PDF"]);
    await expect(draft).toHaveValue("家用电脑草稿");
    await fileNames.nth(1).hover();
    await expect(page.getByRole("button", {name:"移除 three_js.md"})).toHaveCSS("opacity", "1");
    await page.getByRole("button", {name:"移除 three_js.md"}).click();
    await fileNames.last().hover();
    await page.getByRole("button", {name:"移除 report.PDF"}).click();
    const composerHeight = await page.locator(".composer").evaluate(el => el.clientHeight);
    await pasteScreenshot(draft);
    const thumbnails = page.locator(".chips .draftImage img");
    const removeImage = page.getByRole("button", {name:"移除 image.png"});
    await expect(removeImage).toHaveCount(1);
    await pasteScreenshot(draft);
    await expect(removeImage).toHaveCount(2);
    await expect(thumbnails).toHaveCount(2);
    await expect.poll(() => thumbnails.evaluateAll(images => images.every(image =>
      (image as HTMLImageElement).naturalWidth > 0 && image.clientWidth === image.clientHeight))).toBe(true);
    const tile = page.locator(".chips .draftFile");
    const box = await tile.boundingBox();
    const photo = await thumbnails.first().boundingBox();
    const icon = await tile.locator(".fileGlyph").boundingBox();
    const caption = await fileNames.boundingBox();
    assert(box && photo && icon && caption && Math.abs(box.height - photo.height) < 1 &&
      Math.abs(box.y - photo.y) < 1 && icon.y + icon.height < caption.y);
    if (width === 1360) {
      await page.mouse.move(0, 0);
      await expect(page.getByRole("button", {name:"移除 draft.txt"})).toHaveCSS("opacity", "0");
      await expect(removeImage.first()).toHaveCSS("opacity", "0");
      await thumbnails.first().hover();
      await expect(removeImage.first()).toHaveCSS("opacity", "1");
      await expect(removeImage.last()).toHaveCSS("opacity", "0");
    } else {
      await expect(removeImage.first()).toHaveCSS("opacity", "1");
    }
    await page.locator(".composer").screenshot({path:join(tmpdir(), "aihub-preview-" + width + ".png")});
    const viewer = page.getByRole("dialog", {name:"image.png"});
    await thumbnails.first().click();
    await expect(viewer.locator("img")).toHaveJSProperty("naturalWidth", 480);
    await expect(viewer.locator("img")).toHaveJSProperty("naturalHeight", 360);
    const shownWidth = () => viewer.locator("img").evaluate(el => el.getBoundingClientRect().width);
    const fit = await shownWidth();
    await viewer.getByRole("button", {name:"放大查看"}).click();
    await expect.poll(shownWidth).toBeGreaterThan(fit);
    await viewer.locator(".originalCanvas button").click();
    await expect.poll(shownWidth).toBe(fit);
    if (width === 390) {
      const session = await page.context().newCDPSession(page);
      const box = (await viewer.locator(".originalCanvas").boundingBox())!;
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...xs: number[]) =>
        session.send("Input.dispatchTouchEvent", { type, touchPoints: xs.map((x, id) =>
          ({ x: box.x + box.width / 2 + x, y: box.y + box.height / 2, id })) });
      await touch("touchStart", -35, 35);
      await touch("touchMove", -90, 90);
      await touch("touchEnd");
      await expect.poll(shownWidth).toBeGreaterThan(fit * 2);
      const left = async () => (await viewer.locator("img").boundingBox())!.x;
      const before = await left();
      await touch("touchStart", 0);
      await touch("touchMove", 50);
      await touch("touchEnd");
      await expect.poll(left).toBeGreaterThan(before + 30);
      await touch("touchStart", -100, 100);
      await touch("touchMove", -20, 20);
      await touch("touchEnd");
      await expect.poll(shownWidth).toBe(fit);
      await session.detach();
    }
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await thumbnails.first().hover();
    await removeImage.first().click();
    await expect(viewer).toHaveCount(0);
    await expect(thumbnails).toHaveCount(1);
    await expect(draft).toHaveValue("家用电脑草稿");
    await page.reload();
    await expect(thumbnails).toHaveCount(1);
    await thumbnails.first().click();
    await expect(viewer.locator("img")).toHaveJSProperty("naturalHeight", 360);
    await viewer.getByRole("button", {name:"关闭"}).click();
    await expect(viewer).toHaveCount(0);
    await expect(draft).toHaveValue("家用电脑草稿");
    await expect(page.locator(".chips")).toContainText("draft.txt");
    await page.goBack();
    await expect(page.locator(".chatTitle")).toHaveText("办公电脑会话");
    await expect(draft).toHaveValue("办公电脑草稿");
    await expect(page.locator(".chips")).toHaveCount(0);
    await select("家用电脑");
    await expect(page.locator(".chips")).toContainText("draft.txt");
    await thumbnails.first().hover();
    await removeImage.click();
    await expect.poll(() => page.evaluate(async () =>
      (await (await caches.open("aihub-draft-images-v1")).keys()).length)).toBe(0);
    await expect(fileNames).toHaveText(["draft.txt"]);
    await expect(page.locator(".composer")).toHaveJSProperty("clientHeight", composerHeight);
    const before = writes.length;
    let release!: () => void;
    gate = new Promise<void>((r) => {
      release = r;
    });

    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await expect.poll(() => writes.length).toBe(before + 1);
    const preview = page.locator(".outgoingMessage");
    await expect(preview).toContainText("家用电脑草稿");
    await expect(preview).toContainText("draft.txt");
    await expect(preview).toContainText("发送中");
    await expect(draft).toHaveValue("");
    await expect(page.locator(".chips")).toHaveCount(0);
    await draft.fill("提交之后的新草稿");
    await select("办公电脑");
    await expect(preview).toHaveCount(0);
    release();
    await expect(draft).toHaveValue("办公电脑草稿");
    await select("家用电脑");
    await expect(page.locator(".chips")).toHaveCount(0);
    await expect(draft).toHaveValue("提交之后的新草稿");
    await expect(page.locator(".pending")).toHaveCount(0);
    await expect(page.locator(".toast")).toHaveCount(0);
    if (writes.length !== before + 1) throw Error("切换设备时重复提交");
    if (width === 1360) {
      await page.getByRole("button", { name: "发送消息", exact: true }).click();
      await expect.poll(() => writes.length).toBe(before + 2);
      await expect(draft).toHaveValue("");
      await expect(page.locator(".toast")).toHaveCount(0);
      assert.equal(archiveRequests.length, 0, "normal use fetched archives");
      liveText = "另一端刚追加的回复";
      const pulse = setInterval(() => agents[0].announce(), 140);
      try { await expect(page.getByText(liveText, { exact: true })).toBeVisible({timeout:6000}); }
      finally { clearInterval(pulse); }
      assert.equal(maxInFlight, 1, "overlapping reads of the selected conversation");
      liveText = "没有推送时的后续回复";
      await expect(page.getByText(liveText, {exact:true})).toBeVisible({timeout:8500});
      const cachedText = liveText;
      await page.getByRole("button", { name:"新建会话",exact:true }).click();
      let releaseWarm!: () => void;
      warmRead = new Promise<void>(r => { releaseWarm = r; });
      liveText = "切回时从本机读到的新回复";
      try {
        await page.locator(".listRow").filter({hasText:"家用电脑会话"}).first().click();
        await expect(page.getByText(cachedText,{exact:true})).toBeVisible();
      } finally { releaseWarm(); warmRead = undefined; }
      await expect(page.getByText(liveText,{exact:true})).toBeVisible();
      const beforeReads = delayedReads;
      liveText = "家用电脑的延迟响应";
      agents[0].announce();
      await expect.poll(() => delayedReads).toBeGreaterThan(beforeReads);
      await select("办公电脑");
      await expect.poll(() => inFlight).toBe(0);
      await expect(page.getByText(liveText,{exact:true})).toHaveCount(0);
      liveText = "";
      await select("家用电脑");
      assert.equal(archiveRequests.length, 0);
      await page.getByRole("button",{name:"已归档",exact:true}).click();
      await expect(page.getByText("归档第一页",{exact:true})).toBeVisible();
      assert.equal(archiveRequests.length, 1);
      await page.getByRole("button",{name:"加载更多归档会话"}).click();
      await expect(page.getByText("归档第二页",{exact:true})).toBeVisible();
      assert.equal(archiveRequests.length, 2);
      await page.getByRole("button",{name:"新建会话",exact:true}).click();
      const homeRows = page.locator(".chatNav").filter({hasText:"家用电脑会话"});
      const unread = homeRows.getByRole("img",{name:"有未读消息"});
      const working = homeRows.getByRole("img",{name:"正在处理"});
      await expect(unread).toHaveCount(0);
      homeStatus = "active";
      agents[0].announce();
      await expect(working).toHaveCount(3);
      for (const badge of await working.all()) {
        await expect(badge).toBeVisible();
        await expect(badge).toHaveText("");
        await expect(badge.locator("svg.spin")).toBeVisible();
      }
      await homeRows.first().click();
      homeFlags = ["waitingOnUserInput"];
      agents[0].announce();
      await expect(homeRows.getByRole("img", { name: "等待输入" })).toHaveCount(3);
      await expect(page.getByText("Codex 正在等待回答", { exact: true })).toBeVisible();
      homeFlags = ["waitingOnApproval"];
      agents[0].announce();
      await expect(page.getByText("Codex 正在等待审批", { exact: true })).toBeVisible();
      await expect(page.locator(".remoteApprovalHelp")).toHaveCount(0);
      const approvalToken = randomUUID();
      activeApproval = { token: approvalToken, kind: "command", command: "echo approval fixture", cwd: "C:/test", expiresAt: Date.now() + 90000,
        canAllow: true, canDeny: true, submitted: false };
      const queue = page.getByRole("region", { name: "Codex 待审批请求" });
      await expect(queue.getByText("echo approval fixture")).toBeVisible();
      await expect(queue.locator("time")).toBeVisible();
      assert.deepEqual(approvalDecisions, []);
      await queue.getByRole("button", { name: "允许一次" }).click();
      await expect(queue).toHaveCount(0);
      assert.deepEqual(approvalDecisions, [{ token: approvalToken, decision: "accept" }]);
      const denyToken = randomUUID();
      activeApproval = { token: denyToken, kind: "network", network: { host: "example.test", protocol: "https" },
        canAllow: true, canDeny: true, submitted: false };
      await expect(queue.getByText("example.test")).toBeVisible();
      await queue.getByRole("button", { name: "拒绝" }).click();
      await expect(queue).toHaveCount(0);
      assert.deepEqual(approvalDecisions.at(-1), { token: denyToken, decision: "decline" });
      homeFlags = [];
      agents[0].announce();
      await expect(page.getByText("Codex 正在等待审批", { exact: true })).toHaveCount(0);
      const sendButton = page.getByRole("button", { name: "发送消息", exact: true });
      await expect(page.getByText("更新接入端后可在任务处理中发送消息", { exact: true })).toBeVisible();
      await expect(sendButton).toBeDisabled();
      await expect(sendButton).toHaveAttribute("data-waiting", "true");
      await expect(sendButton).toHaveCSS("background-color", "rgb(255, 227, 174)");
      await draft.fill("运行中追发的消息");
      const beforeBlockedSend = writes.length;
      await draft.press("Enter");
      assert.equal(writes.length, beforeBlockedSend);
      supportsAppend = true;
      agents[0].announce();
      await expect(page.getByText("任务处理中，可以追加消息", { exact: true })).toHaveCount(0);
      await expect(sendButton).toBeEnabled();
      await sendButton.click();
      await expect.poll(() => writes.length).toBe(beforeBlockedSend + 1);
      await expect(draft).toHaveValue("");
      await expect(working).toHaveCount(3);
      await draft.fill("运行中按 Enter 追发");
      await expect(sendButton).toBeEnabled();
      await draft.press("Enter");
      await expect.poll(() => writes.length).toBe(beforeBlockedSend + 2);
      await expect(draft).toHaveValue("");
      liveTurn = "model-failure-turn";
      modelWaiting = true;
      agents[0].announce();
      await expect(page.getByText("等待模型响应时间较长")).toBeVisible();
      liveIssue = { kind: "timeout", retrying: true };
      agents[0].announce();
      await expect(page.getByText("模型请求异常，正在重试")).toBeVisible();
      await expect(page.getByText("模型接口连接超时。")).toBeVisible();
      homeStatus = "failed";
      liveIssue = { kind: "timeout", retrying: false };
      agents[0].announce();
      await expect(page.getByRole("alert").filter({ hasText: "本轮任务失败" })).toBeVisible();
      await expect(page.getByText("模型请求异常，正在重试")).toHaveCount(0);
      await expect(page.locator(".composerRunning")).toHaveCount(0);
      await page.getByRole("button", { name: "新建会话", exact: true }).click();
      liveTurn = "live-turn";
      liveIssue = undefined;
      modelWaiting = false;
      homeStatus = "completed";
      notices.unshift({ id: 2, thread: threadId, turn: "live-turn", state: "任务完成", created: Date.now() });
      liveText = "后台完成的回复";
      agents[0].announce();
      await expect(working).toHaveCount(0);
      await expect(unread).toHaveCount(3);
      await page.reload();
      await expect(unread).toHaveCount(3);
      readState = {unread:false,revision:"desktop-read"};
      agents[0].announce();
      await expect(unread).toHaveCount(0);
      readState = {unread:true,revision:"desktop-unread"};
      agents[0].announce();
      await expect(unread).toHaveCount(3);
      assert.deepEqual(readChanges, []);
      await select("办公电脑");
      await expect(page.locator(".chatNav").getByRole("img",{name:"有未读消息"})).toHaveCount(0);
      await select("家用电脑");
      await expect(unread).toHaveCount(3);
      await homeRows.first().click();
      await expect(page.getByText(liveText,{exact:true})).toBeVisible();
      await expect(unread).toHaveCount(0);
      assert.deepEqual(readChanges, ["desktop-unread"]);
      readState = {unread:true,revision:"manual-unread"};
      agents[0].announce();
      await expect(unread).toHaveCount(3);
      assert.deepEqual(readChanges, ["desktop-unread"]);
      readState = undefined;
      await page.reload();
      await expect(page.getByText(liveText,{exact:true})).toBeVisible();
      await expect(unread).toHaveCount(0);
      liveText = "已在打开的会话中读到的下一条回复";
      liveTurn = "read-before-notice";
      agents[0].announce();
      await expect(page.getByText(liveText,{exact:true})).toBeVisible();
      await page.getByRole("button",{name:"新建会话",exact:true}).click();
      notices.unshift({ id: 3, thread: threadId, turn: liveTurn, state: "任务完成", created: Date.now() });
      const indexed = page.waitForResponse(r => r.url().endsWith("/tools/codex/notifications"));
      agents[0].announce();
      await indexed;
      await expect.poll(() => page.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.endsWith(":thread-inbox") && k.includes(new URLSearchParams(location.search).get("device")!));
        return key ? JSON.parse(localStorage.getItem(key)!).cursor : 0;
      })).toBe(3);
      await expect(unread).toHaveCount(0);
      liveText = "";
      homeStatus = "idle";
      supportsAppend = false;
      agents[0].announce();
    }
    const settings = page.locator(".deviceBar").getByRole("button", { name: "设置", exact: true });
    const menu = page.getByRole("dialog", { name: "设置", exact: true });
    await expect(page.locator(".deviceBar > button")).toHaveCount(1);
    await settings.click();
    await menu.getByRole("button", { name: "别人共享", exact: true }).click();
    await expect(page.getByRole("heading", { name: "别人共享" })).toBeVisible();
    await settings.click();
    await expect(menu.locator(".settingsContext")).toHaveCount(0);
    await expect(menu.getByRole("group", { name: "全局设置" })).toBeVisible();
    await menu.getByRole("button", { name: "我共享的", exact: true }).click();
    await expect(page.getByRole("heading", { name: "我共享的" })).toBeVisible();
    const categories = page.getByRole("group", { name: "共享类型" });
    await expect(categories.getByRole("button", { name: "Codex", exact: true })).toHaveAttribute("aria-pressed", "true");
    await categories.getByRole("button", { name: "会话", exact: true }).click();
    await expect(page.getByText("还没有共享过会话", { exact: true })).toBeVisible();
    await select("家用电脑");
    if (width === 1360) {
      await settings.click();
      await menu.getByRole("button", { name: "共享 Codex", exact: true }).click();
      const shareDialog = page.getByRole("dialog", { name: "共享 Codex" });
      await expect(shareDialog.getByRole("checkbox")).toHaveCount(0);
      await expect(shareDialog.getByLabel("共享项目")).toHaveCount(0);
      await shareDialog.getByLabel("接收者账号").fill(shareRecipient.name);
      await expect(shareDialog.getByRole("note")).toContainText("此 Codex 的所有会话");
      await shareDialog.getByRole("button", { name: "共享整个 Codex 工作台" }).click();
      await expect(shareDialog.getByText("已授予完整工作台权限")).toBeVisible();
      await shareDialog.getByRole("button", { name: "关闭", exact: true }).click();
      const sessionGrant = store.share(owner.id, ids[0], threadId, shareRecipient, "独立共享会话", "operate");
      await menu.getByRole("button", { name: "我共享的", exact: true }).click();
      const outgoing = page.getByRole("region", { name: "我共享的" });
      await expect(outgoing.getByRole("heading", { name: "家用电脑", exact: true })).toBeVisible();
      await expect(outgoing.getByText("完整工作台权限", { exact: true })).toBeVisible();
      await outgoing.getByRole("button", { name: "管理授权", exact: true }).click();
      await expect(shareDialog.getByText(shareRecipient.name, { exact: true })).toBeVisible();
      await shareDialog.getByRole("button", { name: "关闭", exact: true }).click();
      const agentSearch = outgoing.getByRole("searchbox", { name: "搜索已共享的 Codex" });
      await agentSearch.fill("其他主机");
      await expect(outgoing.getByText("没有匹配的共享")).toBeVisible();
      await categories.getByRole("button", { name: "会话", exact: true }).click();
      await page.reload();
      await expect(outgoing.getByRole("heading", { name: "独立共享会话" })).toBeVisible();
      await outgoing.getByRole("combobox", { name: shareRecipient.name + " 的权限" }).selectOption("read");
      await expect(outgoing.getByText("已更新 " + shareRecipient.name + " 的权限")).toBeVisible();
      page.once("dialog", dialog => dialog.accept());
      const update = page.waitForResponse(r => r.url().endsWith("/" + sessionGrant.id + "/role"));
      await outgoing.getByRole("combobox", { name: shareRecipient.name + " 的权限" }).selectOption("operate");
      assert.equal((await update).status(), 200);
      await categories.getByRole("button", { name: "Codex", exact: true }).click();
      await page.setViewportSize({ width: 320, height: 800 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
      await page.setViewportSize({ width, height: 850 });
      const visitor = await browser.newPage();
      try {
        await visitor.goto(origin + "?sharedAgent=" + ids[0]);
        await visitor.getByLabel("账号", { exact: true }).fill(shareRecipient.name);
        await visitor.getByLabel("密码", { exact: true }).fill(password);
        await visitor.getByRole("button", { name: "登录", exact: true }).click();
        await expect(visitor.getByRole("button", { name: "新建会话", exact: true })).toBeVisible();
        const composer = visitor.getByPlaceholder("给 Codex 发送消息…");
        const before = writes.length;
        await composer.fill("从共享工作台发送");
        await visitor.getByRole("button", { name: "发送消息", exact: true }).click();
        await expect.poll(() => writes.length).toBe(before + 1);
        homeFlags = ["executing"];
        supportsAppend = true;
        visitorQuestion = "共享工作台问题";
        await visitor.goto(origin + "?sharedAgent=" + ids[0] + "&thread=" + threadId);
        const questions = visitor.locator(".desktopQuestions");
        await expect(questions).toContainText(visitorQuestion);
        await questions.getByRole("radio", {name:"甲"}).check();
        await questions.getByRole("button", {name:"发送回答"}).click();
        await expect.poll(() => visitorAnswers.slice()).toEqual(["1. 共享工作台问题\n回答：甲"]);
        visitorQuestion = "";
        homeFlags = [];
        supportsAppend = false;
        agents[0].announce();
        await outgoing.getByRole("button", { name: "取消共享给 " + shareRecipient.name }).click();
        await page.getByRole("dialog", { name: "取消共享" }).getByRole("button", { name: "确认取消" }).click();
        await expect(outgoing.getByText("已取消共享给 " + shareRecipient.name)).toBeVisible();
        await expect(visitor.getByRole("button", { name: "新建会话", exact: true })).toHaveCount(0);
        const secondOwner = await store.createUser("QA", password);
        const reviewHost = store.enroll(store.issue(secondOwner.id).code, "Review PC");
        store.share(secondOwner.id, reviewHost.id, randomUUID(), shareRecipient, "测试报告");
        store.share(secondOwner.id, reviewHost.id, randomUUID(), shareRecipient, "发布计划");
        const inboxTab = visitor.locator(".deviceTabs").getByRole("button", { name: "别人共享", exact: true });
        await inboxTab.click();
        await expect(inboxTab).toHaveAttribute("aria-current", "page");
        const sidebar = visitor.getByRole("complementary", { name: "别人共享" });
        const reviews = sidebar.getByRole("region", { name: secondOwner.name });
        await expect(reviews.locator(".chatNav")).toHaveCount(2);
        await expect(sidebar.locator(".brand b")).toHaveText("Codex Hub");
        await reviews.getByRole("button", { name: secondOwner.name, exact: true }).click();
        await expect(reviews.locator(".chatNav")).toHaveCount(0);
        const ownGroup = sidebar.getByRole("region", { name: owner.name });
        const sharedChat = ownGroup.getByRole("button", { name: /独立共享会话/ });
        await sidebar.getByRole("button", { name: "搜索会话" }).click();
        const searchDialog = visitor.getByRole("dialog", { name: "搜索会话" });
        const filter = searchDialog.getByRole("searchbox");
        await filter.fill("qa");
        await expect(searchDialog.locator(".listRow")).toHaveCount(2);
        await filter.fill("测试");
        await expect(searchDialog.locator(".listRow")).toHaveCount(1);
        await searchDialog.getByRole("button", { name: "关闭", exact: true }).click();
        await visitor.setViewportSize({ width: 320, height: 800 });
        const mobileNav = visitor.getByRole("button", { name: "打开导航" });
        await mobileNav.click();
        await sharedChat.click();
        await expect(sidebar).not.toBeVisible();
        await mobileNav.click();
        await expect(sidebar).toBeVisible();
        await visitor.setViewportSize({ width: 1360, height: 800 });
        await expect(sharedChat).toHaveAttribute("aria-current", "page");
        assert.equal(new URL(visitor.url()).searchParams.get("shared"), sessionGrant.id);
        homeFlags = ["waitingOnUserInput"];
        await visitor.reload();
        await expect(sharedChat).toHaveAttribute("aria-current", "page");
        await expect(visitor.getByRole("heading", { name: "独立共享会话" })).toBeVisible();
        await expect(visitor.getByText("Codex 正在等待回答", { exact: true })).toBeVisible({ timeout: 8000 });
        homeFlags = [];
        await expect(visitor.getByText("Codex 正在等待回答", { exact: true })).toHaveCount(0);
        await expect(visitor.locator(".questionReplies dd")).toHaveText(replies.map(row=>row.answer));
        const sharedDownload = visitor.getByRole("link", { name: "下载 index.html" });
        await expect(sharedDownload).toHaveAttribute("download", htmlFile.name);
        const [sharedResult] = await Promise.all([visitor.waitForEvent("download", { timeout: 8000 }), sharedDownload.click()]);
        assert.equal(sharedResult.suggestedFilename(), htmlFile.name);
        assert.equal(await readFile(await sharedResult.path(), "utf8"), "<h1>shared</h1>");
        const sharedInput = visitor.getByRole("textbox", { name: "协作消息" });
        const sharedSend = visitor.getByRole("button", { name: "发送消息", exact: true });
        await expect(visitor.getByRole("button",{name:"会话操作"})).toHaveCount(0);
        await expect(visitor.getByRole("button",{name:"选择模型与推理强度"})).toBeVisible();
        await visitor.getByRole("button",{name:"添加附件或选择模式"}).click();
        const visitorTools = visitor.getByRole("group",{name:"消息工具"});
        await expect(visitorTools.getByRole("button")).toHaveText(["附件","计划模式","目标模式"]);
        await visitorTools.getByRole("button",{name:"计划模式"}).click();
        await expect(visitor.locator(".composeMode")).toHaveText("计划模式");
        await visitor.getByRole("button",{name:"关闭计划模式"}).click();
        homeFlags = ["executing"];
        await sharedInput.fill("从单条共享会话发送");
        await expect(sharedInput).toHaveAttribute("placeholder", "可以先写草稿…", { timeout: 8000 });
        await expect(sharedSend).toBeDisabled();
        supportsAppend = true;
        agents[0].announce();
        await expect(sharedInput).toHaveAttribute("placeholder", "给当前会话追加消息…", { timeout: 8000 });
        await expect(sharedSend).toBeEnabled();
        visitorQuestion = "单条共享问题";
        await visitor.setViewportSize({width:390,height:844});
        await expect(questions).toContainText(visitorQuestion, {timeout:8000});
        await questions.getByRole("radio", {name:"乙"}).check();
        await questions.getByRole("button", {name:"发送回答"}).click();
        await expect(questions).toContainText("回答已发送到会话");
        assert.equal(visitorAnswers[1],"1. 单条共享问题\n回答：乙");
        await expect(sharedInput).toHaveValue("从单条共享会话发送");
        visitorQuestion = "";
        await expect(questions).toHaveCount(0, {timeout:8000});
        visitorQuestion = "已结束轮次中的新问题";
        visitorStatus = "completed";
        await expect(questions).toContainText(visitorQuestion, {timeout:8000});
        await expect(questions.getByRole("radio", {name:"乙"})).toBeVisible();
        await expect(questions).toContainText("开启新一轮对话");
        visitorQuestion = "";
        visitorStatus = "inProgress";
        await expect(questions).toHaveCount(0, {timeout:8000});
        await visitor.setViewportSize({width:1280,height:720});
        await pasteScreenshot(visitor.getByRole("textbox", { name: "协作消息" }));
        await expect(visitor.getByLabel("移除 image.png")).toBeVisible();
        await expect(visitor.locator(".composer .draftImage img")).toBeVisible();
        await visitor.getByRole("button", {name:"查看原图 image.png"}).click();
        await expect(visitor.locator(".originalViewer img")).toHaveJSProperty("naturalWidth", 480);
        await visitor.locator(".originalViewer").getByRole("button", {name:"关闭"}).click();
        await expect(visitor.getByRole("textbox", {name:"协作消息"})).toHaveValue("从单条共享会话发送");
        let release!: () => void;
        gate = new Promise<void>(resolve => { release = resolve; });
        try {
          await sharedSend.click();
          await expect(visitor.locator(".outgoingMessage")).toContainText("从单条共享会话发送");
          await expect(sharedInput).toHaveValue("");
          await sharedInput.fill("下一条草稿");
        } finally { release(); }
        // One ordinary message and one answer through each of the two grants.
        await expect.poll(() => writes.length).toBe(before + 4);
        assert.equal(new Set(writes.slice(before)).size, 4);
        await expect(visitor.locator(".outgoingMessage")).toHaveCount(0);
        await expect(visitor.getByText("从单条共享会话发送", { exact: true })).toHaveCount(1);
        await expect(visitor.getByText("已发送", { exact: true })).toHaveCount(0);
        await expect(sharedInput).toHaveValue("下一条草稿");
        await expect(sharedSend).toBeEnabled();
        homeFlags = [];
        supportsAppend = false;
        agents[0].announce();
        await categories.getByRole("button", { name:"会话", exact:true }).click();
        const permission = outgoing.getByRole("combobox", {name:shareRecipient.name + " 的权限"});
        await permission.selectOption("read");
        await expect(visitor.locator(".topActions")).toContainText("只读",{timeout:9000});
        await expect(sharedInput).toHaveCount(0);
        await expect(visitor.locator(".questionReplies dd")).toHaveText(replies.map(row=>row.answer));
        page.once("dialog", dialog => dialog.accept());
        await permission.selectOption("operate");
        await expect(sharedInput).toHaveValue("下一条草稿",{timeout:9000});
        await outgoing.getByRole("button", { name: "取消共享给 " + shareRecipient.name }).click();
        await page.getByRole("dialog", { name: "取消共享" }).getByRole("button", { name: "确认取消" }).click();
        await expect(visitor.getByText("共享已取消或不存在。",{exact:true})).toBeVisible({timeout:9000});
        await expect(sharedInput).toHaveCount(0);
        await expect(visitor.locator(".questionReplies")).toHaveCount(0);
      } finally {
        await visitor.close();
      }
      await expect(outgoing.getByText("还没有共享过会话", { exact: true })).toBeVisible();
      await select("家用电脑");
    }
    if (!(await menu.isVisible())) await settings.click();
    await menu.getByRole("button", { name: "添加Codex", exact: true }).click();
    await expect(page.locator(".pairCode")).toHaveText(/^[A-F0-9-]{19}$/);
    await page.context().grantPermissions(["clipboard-read","clipboard-write"], { origin });
    const dialog = page.getByRole("dialog", {name:"添加Codex"});
    await expect(dialog.getByRole("link", {name:"下载 Windows 接入包"})).toContainText("Codex Hub Client.exe");
    const supported = dialog.locator(".pairCodex");
    await expect(supported.locator("strong")).toHaveText("Codex");
    await expect(supported).toContainText("Windows 桌面版");
    await expect.poll(() => supported.locator("img").evaluate(image =>
      (image as HTMLImageElement).naturalWidth > 0)).toBe(true);
    const originalCode = await dialog.locator(".pairCode").innerText();
    // Exercise the HTTP fallback while retaining an independent read of the real clipboard.
    if (width === 320) await page.evaluate(() => Object.defineProperty(navigator,"clipboard",{value:undefined,configurable:true}));
    await expect(dialog).not.toContainText("服务端地址");
    await expect(dialog).not.toContainText(origin);
    const copy = dialog.getByRole("button",{name:"复制接入码"});
    await copy.click();
    await expect(copy).toHaveText("已复制");
    const pasted = await page.evaluate(() => Reflect.get(Navigator.prototype,"clipboard",navigator).readText());
    assert.equal(pasted, originalCode);
    await dialog.getByRole("button",{name:"重新生成"}).click();
    await expect(dialog.locator(".pairCode")).toHaveText(/^[A-F0-9-]{19}$/);
    await expect(dialog.locator(".pairCode")).not.toHaveText(originalCode);
    if (await dialog.evaluate(d=>d.scrollWidth>d.clientWidth)) throw Error("接入弹窗超出屏幕");
    await expect(dialog.locator(".pairPackages a")).toHaveCount(1);
    await expect(dialog.getByRole("link", {name:"下载 Windows 接入包"})).toHaveAttribute("href", "/api/client-package/windows");
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    if (width === 1360) {
      for (const name of ["临时设备别名","家用电脑"]) {
        await settings.click();
        await menu.getByRole("button", { name: "Codex 设置", exact: true }).click();
          await expect(page.getByText("已是最新版本。", { exact: true })).toBeVisible();
        const downloads = page.getByRole("region", {name:"更新接入端"});
        await expect(downloads.getByRole("link")).toHaveCount(1);
        await expect(downloads.getByRole("link", {name:"下载 Windows 接入包"})).toHaveAttribute("href", "/api/client-package/windows");
        await page.getByLabel("Codex 名称",{exact:true}).fill(name);
        await page.getByRole("button",{name:"保存名称"}).click();
        await expect(page.locator(".deviceTabs [aria-current=page]")).toContainText(name);
      }
    }
    // Exercise a cold open and both scroll positions during a slow history request.
    let finishInitial!: () => void, finishOlder!: () => void;
    const initialPage = new Promise<void>(r => { finishInitial = r; });
    const olderPage = new Promise<void>(r => { finishOlder = r; });
    let olderReads = 0, initialReads = 0, earliestReads = 0;
    const itemReads: string[] = [];
    await page.route("**/tools/codex/threads/" + threadId + "?*", async route => {
      const query = new URL(route.request().url()).searchParams;
      const itemCursor = query.get("itemCursor");
      if (itemCursor) {
        itemReads.push(itemCursor);
        if (itemCursor === "last-tools") return route.fulfill({json:{items:[], nextItemCursor:"last-prompt"}});
        if (itemCursor === "first-prompt" && itemReads.filter(c => c === itemCursor).length === 1)
          return route.fulfill({status:503, json:{error:"临时离线"}});
        return route.fulfill({json:{items:[{id:itemCursor,role:"user",files:[],
          attachments:itemCursor === "first-prompt" ? [{name:"上传截图.png", preview:"/api/previews/"+sampleImage.id}] : [],
          text:itemCursor === "last-prompt" ? "最近一轮的提问" : "最早一轮的提问"}]}});
      }
      const cursor = query.get("cursor");
      if (cursor === "recent") { initialReads++; await initialPage; }
      if (cursor === "history") {
        olderReads++;
        await olderPage;
      }
      if (cursor === "earliest" && ++earliestReads === 1)
        return route.fulfill({status:503, json:{error:"临时离线"}});
      const last = cursor === "recent" ? 24 : cursor === "history" ? 16 : cursor === "earliest" ? 8 : 25;
      const turns = Array.from({length: cursor ? 8 : 1}, (_, i) => ({
        id: "turn-" + (last-i), status:"completed",
        nextItemCursor: last-i === 25 ? "last-tools" : last-i === 1 ? "first-prompt" : undefined,
        items:[...(last-i === 24 ? [replyItem,
          {id:"browser-step",role:"progress",files:[],text:'::browser-complete{title="已检查手机布局"}'},
          {id:"browser-end",role:"assistant",files:[],text:'::browser-complete{title="已检查 \\"样例\\""}'},
          {id:"browser-code",role:"assistant",files:[],text:'~~~\n::browser-complete{title="代码示例"}\n~~~'},
        ] : []), {id:"message-"+(last-i),role:"assistant",files:last-i === 1
          ? [{...sampleImage, imageOffset:"对话 1\n\n".length}, packageFile, reportFile, {id:"c".repeat(64), name:"result.txt"}] : [],
          text:"对话 "+(last-i)+"\n\n"+(last-i === 1 ? richReply : "这是一段历史消息。".repeat(55)) +
            (last-i === 25 ? "\n\n:::question_for_user{}\n\n### 按这份方案继续？\n\n1. **按方案实施**\n\n:::" :
             last-i === 24 ? "\n\n:::question_for_user{recommend=1}\n\n### 选择版本？\n\n1. **精简版**\n   _便于测试_\n\n2. **完整版**\n\n:::" : "")}],
      }));
      return route.fulfill({json:{thread:{id:threadId,title:"家用电脑会话"}, turns,
        incremental:query.has("latest"), nextCursor:cursor === "earliest" ? null : cursor === "history" ? "earliest" : cursor ? "history" : "recent"}});
    });
    await page.goto(origin + "/?device=" + ids[0] + "&thread=" + threadId);
    const transcript = page.locator("article.conversation");
    const turns = transcript.locator(".turn");
    await expect(turns).toHaveCount(1);
    await expect(transcript.getByRole("button",{name:"正在加载较早对话…"})).toHaveAttribute("aria-busy","true");
    await expect(transcript.locator(".message.user")).toHaveText("最近一轮的提问");
    assert.deepEqual(itemReads, ["last-tools","last-prompt"]);
    finishInitial();
    await expect(turns).toHaveCount(9);
    await expect(transcript.locator(".browserActivity")).toHaveText(["已检查手机布局", '已检查 "样例"']);
    await expect(transcript).not.toContainText(":::question_for_user");
    const earlierQuestion = transcript.getByRole("region",{name:"选择版本？"});
    await expect(earlierQuestion.getByText("推荐")).toBeVisible();
    await expect(earlierQuestion.getByText("便于测试")).toBeVisible();
    await expect(earlierQuestion.getByRole("button")).toHaveCount(0);
    const replyPanel = page.locator("footer .replyPanel");
    await expect(replyPanel).toContainText("按这份方案继续？");
    await expect(transcript).not.toContainText("按这份方案继续？");
    const replySend = replyPanel.getByRole("button", {name:"发送", exact:true});
    const option = replyPanel.getByRole("checkbox", {name:"按方案实施"});
    const custom = replyPanel.getByRole("textbox");
    await expect(replyPanel.locator(".replyActions button")).toHaveText(["跳过", "发送"]);
    await expect(replySend).toBeDisabled();
    await expect(option).not.toBeChecked();
    await page.locator("footer").screenshot({path:join(tmpdir(),"reply-preview-"+width+".png")});
    const originalDraft = await draft.inputValue();
    await draft.fill("保留草稿");
    const sends = writes.length;
    await option.check();
    await expect(replySend).toBeEnabled();
    await expect(draft).toHaveValue("保留草稿");
    await custom.fill("另一个回答");
    await expect(option).not.toBeChecked();
    await option.check();
    await expect(custom).toHaveValue("");
    await option.uncheck();
    await expect(replySend).toBeDisabled();
    await draft.fill(originalDraft);
    await expect(transcript.locator("pre code")).toContainText('::browser-complete{title="代码示例"}');
    const questions = transcript.locator(".user .questionReplies");
    await expect(questions).toHaveCount(1);
    await expect(questions.locator("dt,dd")).toHaveText(replies.flatMap(row=>[row.question,row.answer]));
    await expect(questions).not.toContainText(/send_user_message_question_reply|questionItemId|call_test/);
    await expect(questions.locator("dd").last()).toHaveCSS("white-space","pre-wrap");
    assert(await questions.evaluate(el=>el.scrollWidth<=el.clientWidth &&
      getComputedStyle(el.querySelector("dt")!).color!==getComputedStyle(el.querySelector("dd")!).color));
    assert.equal(initialReads, 1);
    assert.equal(olderReads,0,"opening a conversation should prefetch only one history page");
    const scroller = page.locator(".content");
    const jump = page.getByRole("button", { name: "回到最新消息", exact: true });
    await expect(jump).toHaveCount(0);
    const sentBubble = transcript.locator(".message.user .bubble").last();
    await expect(sentBubble).toHaveCSS("background-color", "rgb(243, 243, 243)");
    await expect(sentBubble).toHaveCSS("color", "rgb(23, 23, 23)");
    await expect(sentBubble).toHaveCSS("border-bottom-right-radius", "26px");
    if (width === 1360) {
      await scroller.hover();
      await page.mouse.wheel(0,-16000);
    } else {
      await scroller.evaluate(el => { el.scrollTop = 90; });
      const box = (await scroller.boundingBox())!;
      const touch = await page.context().newCDPSession(page);
      const point = (offset: number) => [{ x: box.x + box.width / 2, y: box.y + 60 + offset }];
      await touch.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:point(0)});
      for (const offset of [40, 85, 140, 200])
        await touch.send("Input.dispatchTouchEvent", {type:"touchMove", touchPoints:point(offset)});
      await touch.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
      await touch.detach();
      await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBe(0);
    }
    const pendingButton = transcript.getByRole("button",{name:"正在加载较早对话…"});
    await expect(jump).toBeInViewport();
    await expect(pendingButton).toHaveAttribute("aria-disabled","true");
    // Move deeper into the conversation before the pending page arrives.
    const readingText = transcript.getByText(width === 1360 ? "对话 19" : "对话 17",{exact:true});
    if (width === 1360) await readingText.evaluate(el => el.scrollIntoView({block:"center"}));
    const position = (await readingText.boundingBox())!.y;
    finishOlder();
    await expect(turns).toHaveCount(17);
    await expect(transcript.getByText("已加载 8 轮较早对话")).toHaveCount(1);
    assert(Math.abs((await readingText.boundingBox())!.y - position) <= 2, "reading position moved during paging");
    assert.equal(olderReads,1);
    assert.equal(earliestReads,0,"loading one page should not cascade");
    await scroller.focus();
    await page.keyboard.press("Home");
    await transcript.getByRole("button",{name:"加载失败，点击重试"}).click();
    await expect(turns).toHaveCount(25);
    await expect(transcript.getByText("已到会话开头")).toHaveCount(1);
    assert.equal(earliestReads,2);
    const first = transcript.locator('.turn[data-turn-id="turn-1"]');
    await first.scrollIntoViewIfNeeded();
    await transcript.getByRole("button",{name:"本轮消息读取失败，点击重试"}).click();
    await expect(first.locator(".message")).toHaveText(["最早一轮的提问", /对话 1/]);
    await expect(transcript.locator(".message.user")).toHaveCount(3);
    const link = first.getByRole("link", {name:"下载 Codex Hub Client v" + clientVersion, exact:true});
    await expect(link.locator("svg")).toBeVisible();
    await expect(first.locator("a[download]")).toHaveCount(3);
    await expect(first).not.toContainText(packageFile.name);
    const base = "/api/devices/" + ids[0] + "/tools/codex/files/";
    const picture = first.getByRole("img", {name:"转盘截图"});
    const previewUrl = "/api/devices/" + ids[0] + "/tools/codex/previews/" + sampleImage.id;
    await expect(picture).toHaveAttribute("src", previewUrl);
    await picture.scrollIntoViewIfNeeded();
    await expect.poll(() => picture.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1);
    const chatUrl = page.url();
    const windows = page.context().pages().length;
    for (const selector of [".imageLink", ".inlineImage"]) {
      const open = first.locator(selector);
      await open.scrollIntoViewIfNeeded();
      const top = await scroller.evaluate(el => el.scrollTop);
      if (width === 1360) await open.click();
      else await open.tap();
      const original = page.locator("dialog.originalViewer");
      await expect(original.locator("img")).toHaveAttribute("src", previewUrl);
      await expect(original.locator("img")).toHaveJSProperty("naturalWidth", 1);
      assert.equal(page.url(), chatUrl);
      assert.equal(page.context().pages().length, windows);
      await original.getByRole("button", {name:"关闭"}).click();
      await expect(original).toHaveCount(0);
      assert(Math.abs(await scroller.evaluate(el => el.scrollTop) - top) <= 2);
    }
    await expect(first.locator(".bubble img")).toHaveCount(1);
    await expect(first).toContainText("外部图片");
    await expect(link).toHaveAttribute("href", base + packageFile.id);
    await expect(first.getByRole("link",{name:"汇总报告"})).toHaveAttribute("href", base + reportFile.id);
    await expect(first.getByRole("link",{name:/本地同名/})).toHaveCount(0);
    await expect(first.getByRole("link",{name:"result.txt"})).toHaveAttribute("href", base + "c".repeat(64));
    await expect(first.getByRole("link",{name:"外部链接"})).toHaveAttribute("href", "https://example.com/" + packageFile.name);
    for (const anchor of await first.locator(".bubble a").all()) {
      await expect(anchor).toHaveCSS("font-weight", "700");
    }
    const table = first.getByRole("table");
    await expect(table.locator("th").first()).toHaveCSS("text-align", "left");
    await expect(table.locator("th").last()).toHaveCSS("text-align", "right");
    await expect(table.locator("td").first()).toHaveCSS("border-left-width", "0px");
    assert(await table.evaluate(el => el.clientWidth >= el.parentElement!.clientWidth - 1));
    if (width === 1360) {
      const [download] = await Promise.all([page.waitForEvent("download", {timeout:8000}), link.click()]);
      assert.equal(download.suggestedFilename(), packageFile.name);
      assert.equal(await readFile(await download.path(), "utf8"), "家用电脑下载样本");
    }
    const arrow = (await jump.boundingBox())!;
    const viewport = (await scroller.boundingBox())!;
    assert(Math.abs(arrow.x + arrow.width / 2 - viewport.x - viewport.width / 2) <= 2);
    assert(arrow.y + arrow.height <= viewport.y + viewport.height);
    const draftBeforeJump = await draft.inputValue();
    if (width === 390) {
      const top = await scroller.evaluate(el => el.scrollTop);
      const refreshed = page.waitForResponse(r => r.url().includes("/threads/") && r.url().includes("view=recent"), {timeout:3000});
      await page.evaluate(() => {
        document.dispatchEvent(new Event("freeze"));
        document.dispatchEvent(new Event("resume"));
      });
      await refreshed;
      await page.waitForTimeout(300);
      assert(Math.abs(await scroller.evaluate(el => el.scrollTop) - top) <= 2);
      await expect(jump).toBeVisible();
    }
    await jump.click();
    await expect(jump).toHaveCount(0);
    await expect.poll(() => scroller.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(2);
    await expect(draft).toHaveValue(draftBeforeJump);
    await scroller.evaluate(el => { el.scrollTop -= 32; });
    await expect(jump).toBeVisible();
    await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(jump).toHaveCount(0);
    await replyPanel.getByRole("button", {name:"跳过"}).click();
    const reopen = transcript.getByRole("button", {name:"重新回答问题"});
    await expect(replyPanel).toHaveCount(0);
    await reopen.click();
    await replyPanel.getByRole("button", {name:"关闭问题"}).click();
    await reopen.click();
    assert.equal(writes.length, sends);
    await draft.fill("保留草稿");
    const prompts: string[] = [];
    await page.route("**/tools/codex/actions", async route => {
      const payload = route.request().postDataJSON();
      assert.equal(payload.action, "send");
      assert.equal(payload.threadId, threadId);
      assert(!payload.attachments?.length);
      prompts.push(payload.prompt);
      if (prompts.length === 1) return route.fulfill({status:400,json:{error:"发送失败"}});
      return route.fulfill({json:{state:"confirmed",threadId,message:"已同步"}});
    });
    await custom.fill("手动回答");
    await replySend.click();
    await expect.poll(() => prompts.length).toBe(1);
    await expect(replySend).toBeEnabled();
    await expect(custom).toHaveValue("手动回答");
    if (width === 1360) await option.check();
    await replySend.click();
    await expect(replyPanel).toHaveCount(0);
    assert.deepEqual(prompts,["手动回答",width === 1360 ? "按方案实施" : "手动回答"]);
    await expect(draft).toHaveValue("保留草稿");
    const fits = await page.evaluate(
      () =>
        document.documentElement.scrollWidth === innerWidth &&
        document.querySelector("footer")!.getBoundingClientRect().bottom <=
          innerHeight + 1,
    );
    if (!fits || errors.length)
      throw Error("页面布局或运行错误 " + errors.join(","));
    if (width === 320) await checkOwnPassword(page, owner.name, false);
    await page.close();
    console.log("PASS portal " + width + "px");
  }
} finally {
  await browser.close();
  for (const a of agents) a.close();
  await app.close();
  await rm(directory, { recursive: true, force: true });
}
