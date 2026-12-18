import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const origin = process.env.CODEX_WEB_TEST_ORIGIN || "http://127.0.0.1:4317";
const browser = await chromium.launch({
  channel: "msedge",
  headless: true,
  args: ["--no-proxy-server"],
});
try {
  for (const [width, height] of [
    [1440, 960],
    [390, 844],
    [320, 640],
  ]) {
    const mobile = width < 761;
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
    });
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.route("**/api/usage", (route) =>
      route.fulfill({
        json: {
          plan: "pro",
          updatedAt: Date.now(),
          buckets: [
            {
              id: "codex",
              name: null,
              windows: [
                { minutes: 10080, usedPercent: 87, resetsAt: 2000000000 },
              ],
            },
            {
              id: "review",
              name: "Review",
              windows: [{ minutes: 300, usedPercent: null, resetsAt: null }],
            },
          ],
        },
      }),
    );
    await page.goto(origin);
    await page
      .locator(".connection")
      .getByText("Codex 已连接")
      .waitFor({ state: "attached" });
    const response = await page.request.get(origin + "/api/threads");
    const { threads } = await response.json();
    assert.ok(
      threads.length,
      "Use a desktop with at least one active conversation.",
    );
    const target = threads[0];
    if (mobile) await page.getByRole("button", { name: "打开导航" }).click();
    const footer = page.locator(".connection");
    const usage = footer.getByRole("img", { name: "套餐剩余额度 13%" });
    await usage.waitFor();
    assert.equal(await usage.locator("strong").innerText(), "13%");
    assert.equal(await usage.locator(".usageTrack i").evaluate(el => (el as HTMLElement).style.width), "13%");
    assert.equal(await footer.locator("small").count(), 0);
    assert.ok((await footer.boundingBox())!.height < 50);
    await page.getByRole("button", { name: "搜索会话", exact: true }).click();
    await page.getByPlaceholder("搜索标题或项目…").fill(target.title);
    await page.locator("dialog .listRow").first().click();
    await page.locator(".conversation").waitFor();
    assert.equal(await page.locator(".chatTitle").textContent(), target.title);
    assert.equal(new URL(page.url()).searchParams.get("thread"), target.id);
    await page.getByRole("button", { name: "会话操作" }).click();
    await page.getByRole("button", { name: "重命名", exact: true }).click();
    await page.getByRole("dialog").waitFor();
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByLabel("消息", { exact: true }).fill("界面验收草稿");
    const dims = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
      bottom: document.querySelector("footer")!.getBoundingClientRect().bottom,
      height: innerHeight,
    }));
    assert.equal(dims.scroll, dims.width);
    assert.ok(dims.bottom <= dims.height + 1);
    await page.goBack();
    await page.locator(".home h1").waitFor();
    // Use a fixed transcript to check rich text even when the newest real chat is empty.
    const idle = { ...target, status: { type: "idle" } };
    await page.route("**/api/threads?*", (route) =>
      route.fulfill({
        json: {
          threads:
            new URL(route.request().url()).searchParams.get("archived") ===
            "true"
              ? []
              : [idle],
          nextCursor: null,
        },
      }),
    );
    await page.route("**/api/models", (route) =>
      route.fulfill({
        json: {
          models: [
            {
              id: "test-model",
              name: "Test Model",
              efforts: ["low", "high"],
              defaultEffort: "low",
            },
          ],
          fields: {
            create_thread: ["model", "thinking"],
            send_message_to_thread: ["model", "thinking"],
          },
        },
      }),
    );
    const submissions: Record<string, unknown>[] = [];
    await page.route("**/api/actions", (route) => {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({
        json: { state: "rejected", message: "界面测试已捕获请求" },
      });
    });
    let working = true;
    let currentActivity: string | undefined;
    let linkedChat = false;
    const changedFiles = [
      "src/app.ts",
      "src/main.ts",
      "style.css",
      "test/ui.ts",
    ].map((path) => ({ path, added: 2, removed: 1 }));
    let reviews = 0;
    await page.route("**/turns/sample/changes", (route) => {
      reviews++;
      return route.fulfill({
        json: {
          edits: [
            {
              path: "src/app.ts",
              kind: "update",
              text: "@@ -1 +1 @@\n-old\n+new",
            },
            { path: "style.css", kind: "add", text: "body {}" },
          ],
        },
      });
    });
    await page.route(url => url.pathname === "/api/threads/" + target.id, (route) =>
      route.fulfill({
        json: {
          thread: { ...idle, model: "test-model", reasoningEffort: "low" },
          turns: [
            {
              id: "sample",
              status: working ? "inProgress" : "completed",
              currentActivity,
              durationMs: working ? null : 118000,
              fileSummary: changedFiles,
              items: [
                { id: "q", role: "user", text: "检查这个项目", files: [] },
                { id: "p1", role: "progress", text: "开始检查", files: [] },
                {
                  id: "step",
                  role: "tool",
                  text: "执行命令",
                  detail: "npm test",
                  files: [],
                },
                {
                  id: "p2",
                  role: "progress",
                  text: "已完成检查，正在验证",
                  files: [],
                },
                {
                  id: "edit",
                  role: "tool",
                  text: "编辑文件",
                  changes: [{ path: "src/app.ts", added: 2, removed: 1 }],
                  files: [],
                },
                {
                  id: "a",
                  role: "assistant",
                  files: [],
                  text: [
                    "## 检查结果",
                    "",
                    "- **通过**",
                    "- 见 [说明](https://example.org/guide)",
                    linkedChat
                      ? "[打开会话](" + origin + "/?thread=" + target.id + ")"
                      : "[刷新查看](" + origin + "/)",
                    "",
                    "路径为 `src/app.ts`。",
                    "",
                    "```ts",
                    "const value = '" + "x".repeat(180) + "';",
                    "```",
                    "",
                    "| 项目 | 结果 |",
                    "| --- | --- |",
                    "| 构建 | 成功 |",
                  ].join("\n"),
                },
              ].filter((i) => !working || i.role !== "assistant"),
            },
          ],
          nextCursor: null,
        },
      }),
    );
    await page.clock.install();
    await page.goto(origin + "/?thread=" + target.id);
    const turn = page.locator(".turn");
    const pending = turn.locator(".timeLabel[role=status]");
    await pending.getByText("正在处理", { exact: true }).waitFor();
    assert.deepEqual(await turn.locator(":scope > .progress").allInnerTexts(), [
      "开始检查",
      "已完成检查，正在验证",
    ]);
    assert.equal(await turn.locator(".changeCard").count(), 0);
    await turn.locator(".workLog > summary").last().click();
    for (const step of ["Testing desktop UI flows", "构建项目"]) {
      currentActivity = step;
      await page.clock.fastForward(19000);
      await pending.getByText(step, { exact: true }).waitFor();
      assert.ok(
        await pending.evaluate(
          (el) => el === el.parentElement?.lastElementChild,
        ),
      );
      assert.equal(await turn.locator(".changeCard").count(), 0);
    }
    working = false;
    await page.clock.fastForward(19000);
    const answer = page.locator(".turn .assistant");
    await answer.locator("table").waitFor();
    assert.equal(await pending.count(), 0);
    assert.equal(await answer.locator("li strong").textContent(), "通过");
    assert.equal(
      await answer.getByRole("link", { name: "说明" }).getAttribute("href"),
      "https://example.org/guide",
    );
    const refresh = answer.getByRole("link", { name: "刷新查看" });
    assert.equal(await refresh.getAttribute("href"), origin + "/");
    assert.equal(
      await refresh.evaluate((el) => getComputedStyle(el).fontWeight),
      "700",
    );
    assert.equal(await answer.locator(".siteCard").count(), 0);
    assert.equal(await answer.locator("p code").textContent(), "src/app.ts");
    assert.ok(
      await answer
        .locator("pre")
        .evaluate((el) => el.scrollWidth > el.clientWidth),
    );
    assert.equal(
      await page.locator(".content").evaluate((el) => el.scrollWidth),
      await page.locator(".content").evaluate((el) => el.clientWidth),
    );
    const log = page.locator(".workLog");
    assert.match(
      await log.locator(":scope > summary").innerText(),
      /1分钟 58秒/,
    );
    assert.equal(await log.getAttribute("open"), null);
    await log.locator(":scope > summary").click();
    await log.locator(".workStep summary").click();
    assert.equal(await log.locator("pre").innerText(), "npm test");
    assert.equal(
      await page.locator(".changeCard li > span").first().textContent(),
      "src/app.ts",
    );
    const card = turn.locator(".changeCard");
    assert.equal(
      await card.locator(".changeHeading strong").innerText(),
      "已编辑 4 个文件",
    );
    assert.equal(await card.locator("li").count(), 3);
    await card.getByRole("button", { name: "再显示 1 个文件" }).click();
    assert.equal(await card.locator("li").count(), 4);
    await card.getByRole("button", { name: "收起文件列表" }).click();
    assert.equal(await card.locator("li").count(), 3);
    await card.getByRole("button", { name: "折叠文件列表" }).click();
    assert.equal(await card.locator("li").count(), 0);
    await card.getByRole("button", { name: "展开文件列表" }).click();
    assert.equal(reviews, 0);
    await card.getByRole("button", { name: "查看变更" }).click();
    const review = page.getByRole("dialog", { name: "本轮文件变更" });
    await review.getByText("@@ -1 +1 @@", { exact: false }).waitFor();
    await review.getByRole("combobox").selectOption("style.css");
    assert.equal(await review.locator("pre").innerText(), "body {}");
    assert.equal(
      await review.evaluate((el) => el.scrollWidth <= el.clientWidth),
      true,
    );
    await page.keyboard.press("Escape");
    assert.equal(await review.count(), 0);
    linkedChat = true;
    await page.clock.fastForward(19000);
    await answer.locator(".siteCard").waitFor();
    assert.equal(
      await answer.locator(".siteCard").getAttribute("href"),
      origin + "/?thread=" + target.id,
    );
    for (const action of ["send", "create"]) {
      if (action === "create") await page.goto(origin);
      const picker = page.getByRole("button", { name: "选择模型与推理强度" });
      await picker.click();
      await page
        .getByRole("combobox", { name: "模型", exact: true })
        .selectOption("test-model");
      await page
        .getByRole("combobox", { name: "推理强度", exact: true })
        .selectOption("high");
      await page.getByRole("button", { name: "应用到下一条消息" }).click();
      assert.match(await picker.innerText(), /Test Model/);
      await page.getByLabel("消息", { exact: true }).fill("验收");
      await Promise.all([
        page.waitForResponse((r) => r.url() === origin + "/api/actions"),
        page.getByRole("button", { name: "发送消息", exact: true }).click(),
      ]);
      assert.equal(submissions.at(-1)?.action, action);
      assert.equal(submissions.at(-1)?.model, "test-model");
      assert.equal(submissions.at(-1)?.thinking, "high");
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log("PASS " + width + " × " + height);
  }
} finally {
  await browser.close();
}
