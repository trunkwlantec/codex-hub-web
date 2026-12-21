import { test } from "node:test";
import assert from "node:assert/strict";
import { questionSuffix, replyToCopy } from "../src/inline-question.ts";

const card = ":::question_for_user{}\n\n### 是否开始？\n\n1. **是，开始**\n\n:::";
test("assistant questions preserve surrounding content, options and recommendations", () => {
  const first = ":::question_for_user{recommend=2}\n### 版本？\n1. **精简**\n   _仅核心功能_\n2. **完整**\n\n:::";
  const text = ["前文 **不变**", first, card].join("\n\n").replaceAll("\n", "\r\n");
  const parsed = questionSuffix(text)!;
  assert.equal(parsed.body, "前文 **不变**");
  assert.equal(parsed.questions.length, 2);
  assert.equal(parsed.questions[0].recommended, 2);
  assert.deepEqual(parsed.questions[0].choices, [{label:"精简",description:"仅核心功能"}, {label:"完整"}]);
  assert.equal(parsed.questions[1].title, "是否开始？");
  assert.equal(replyToCopy(card), "### 是否开始？\n\n1. **是，开始**");
  assert.equal(questionSuffix(":::question_for_user{}\n### 补充说明？\n:::")?.questions[0].choices.length, 0);
});

test("ordinary Markdown, incomplete cards and literal code examples remain intact", () => {
  for (const text of [card.slice(0, -1), "示例 " + card, card + "\n说明", card.replace("{}", "{recommend=2}"),
      card.replace("1.", "3."), "~~~md\n" + card, card.replace("**是，开始**", "未知格式")]) {
    assert.equal(questionSuffix(text), undefined);
    assert.equal(replyToCopy(text), text);
  }
  const example = "~~~md\n" + card + "\n~~~";
  assert.equal(questionSuffix(example + "\n\n" + card)?.body, example);
});
