import { tr, activityText } from "./i18n.ts";
import { Fragment, useEffect, useState } from "react";
import { Modal } from "./Modal";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Folder,
  CircleAlert,
  MessageCircleQuestion,
  ChevronRight,
  FileDiff,
  ChevronDown,
  FileText,
  ListChecks,
  Download,
  Maximize2,
  LoaderCircle,
  Terminal,
  Globe,
  ExternalLink,
  Copy,
  Check,
} from "lucide-react";
import type { Link, Root, Nodes } from "mdast";
import type { ChatAttachment, ChangedFile, Item, Turn, TurnIssue } from "./api";
import { useWorkspace } from "./workspace";
import { copyText } from "./clipboard";
import { ImageViewer } from "./ImageViewer";
import { questionSuffix, replyToCopy, type InlineQuestion } from "./inline-question";
import { ChangeReview } from "./ChangeReview";

type ViewImage = (src: string, alt: string) => void;

function Attachment({ file, view }: { file: ChatAttachment; view: ViewImage }) {
  const { base } = useWorkspace();
  const preview = file.preview?.startsWith("/api/previews/")
    ? base + file.preview.slice(5)
    : undefined;
  const [failed, setFailed] = useState(false);
  if (preview && !failed)
    return (
      <button
        type="button"
        className="imageLink"
        onClick={() => view(preview, file.name)}
        aria-label={tr("查看原图 ") + file.name}
      >
        <img
          loading="lazy"
          width="80"
          height="80"
          src={preview}
          alt={file.name}
          onError={() => setFailed(true)}
        />
      </button>
    );
  return (
    <span className="attachmentName">
      <FileText size={14} />
      {file.name}
    </span>
  );
}

// The connector returns approved file IDs and basenames, never a public path.
// Match before react-markdown strips Windows drive letters and file: URLs.
function downloadLinks(files: Item["files"]) {
  if (!files.length) return;
  return (root: Root) => {
    const unique = new Map<string, number | null>();
    files.forEach(({ name }, index) => unique.set(name, unique.has(name) ? null : index));
    const links = new Map<string, Link[]>();
    function collect(node: Nodes) {
      if (node.type === "link") {
        try {
          const path = decodeURIComponent(node.url).replaceAll("\\", "/");
          if (/^(?:[a-z][\w+.-]+:|\/\/|#)/i.test(path) && !/^file:\/\/\//i.test(path))
            return;
          const name = path.split("/").pop();
          if (name && unique.get(name) != null) {
            const group = links.get(name) ?? [];
            group.push(node);
            links.set(name, group);
          }
        } catch {
          // Invalid URL escapes cannot identify a downloadable file.
        }
      } else if ("children" in node) node.children.forEach(collect);
    }
    collect(root);
    files.forEach((file, index) => {
      const matches = links.get(file.name) ?? [];
      const data = { hProperties: { dataDownload: String(index) } };
      // Never guess which of two same-named paths was approved.
      if (matches.length && matches.every(link => link.url === matches[0].url)) {
        for (const link of matches) link.data = data;
      } else {
        root.children.push({
          type: "paragraph",
          children: [{ type: "link", url: "", data, children: [{ type: "text", value: file.name }] }],
        });
      }
    });
  };
}

// Only links that open a specific chat get a workbench preview.
function workbenchLinks() {
  return (root: Root) => {
    function lookup(node: Nodes): string | undefined {
      if (node.type === "link") {
        try {
          const url = new URL(node.url);
          if (
            url.origin === location.origin &&
            !url.username &&
            !url.password &&
            url.pathname === "/" &&
            /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(
              url.searchParams.get("thread") ?? "",
            )
          )
            return url.href;
        } catch {
          /* A relative or non-HTTP link has no site preview. */
        }
      }
      if ("children" in node)
        for (const child of node.children) {
          const match = lookup(child);
          if (match) return match;
        }
    }
    const url = lookup(root);
    if (url)
      root.children.push({
        type: "paragraph",
        children: [],
        data: { hName: "aside", hProperties: { dataWorkbench: url } },
      });
  };
}
export function ReplyCopy({ text, label = tr("复制回复") }: { text: string; label?: string }) {
  const [state, setState] = useState("");
  async function copy() {
    try {
      await copyText(text);
      setState(tr("已复制"));
    } catch {
      setState(tr("请选中正文复制"));
    }
  }
  return (
    <button
      type="button"
      className="replyCopy"
      aria-label={label}
      title={label}
      onClick={copy}
    >
      {state === tr("已复制") ? <Check size={13} /> : <Copy size={13} />}
      <span role="status">{state}</span>
    </button>
  );
}
type QuestionReply = { question: string; answer: string };

// Match a complete user reply only. Leave examples, prose and partial data
// on the normal message path so no user text is silently discarded.
function questionReplies(body: string): QuestionReply[] | undefined {
  const start = "<send_user_message_question_reply>";
  const end = "</send_user_message_question_reply>";
  const text = body.trim();
  if (!text.startsWith(start) || !text.endsWith(end)) return;
  try {
    const rows: unknown = JSON.parse(text.slice(start.length, -end.length));
    if (Array.isArray(rows) && rows.length && rows.every(row =>
      typeof row?.question === "string" && typeof row.answer === "string"
    )) return rows;
  } catch {
    // Invalid JSON is still a readable message.
  }
}

function InlineImage({ src, alt, view }: { src: string; alt: string; view: ViewImage }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span>{alt}</span>;
  return (
    <button type="button" className="inlineImage" onClick={e => { e.preventDefault(); view(src, alt); }}
      aria-label={tr("查看原图 ") + alt}>
      <img loading="lazy" src={src} alt={alt} onError={() => setFailed(true)} />
    </button>
  );
}

type QuestionView = "docked" | (() => void);

function WrittenQuestion({ question }: { question: InlineQuestion }) {
  return <section className="writtenQuestion" aria-label={question.title}>
    <strong>{question.title}</strong>
    {question.choices.map(({ label, description }, i) =>
      <div className="writtenChoice" key={i}>{label}
        {question.recommended === i + 1 && <small className="suggested">{tr("推荐")}</small>}
        {description && <span className="optionDetail">{description}</span>}
      </div>)}
  </section>;
}

function Message({ item, questionView }: { item: Item; questionView?: QuestionView }) {
  const { base } = useWorkspace();
  const [viewing, setViewing] = useState<{ src: string; alt: string }>();
  const view: ViewImage = (src, alt) => setViewing({ src, alt });
  const text = item.displayText ?? item.text;
  const parsed = item.role === "assistant" ? questionSuffix(text) : undefined;
  const body = parsed?.body ?? text;
  const downloads = item.files.filter(file => file.imageOffset === undefined);
  const replies = item.role === "user" ? questionReplies(body) : undefined;
  return (
    <div className={"message " + item.role}>
      {viewing && <ImageViewer source={viewing.src} name={viewing.alt} close={() => setViewing(undefined)} />}
      {item.attachments?.length ? (
        <div className="messageAttachments">
          {item.attachments.map((file, index) => (
            <Attachment view={view} key={file.preview || file.name + index} file={file} />
          ))}
        </div>
      ) : null}
      {replies ? (
        <dl className="bubble questionReplies">
          {replies.map(({ question, answer }, index) => (
            <Fragment key={index}>
              <dt>{question}</dt>
              <dd>{answer}</dd>
            </Fragment>
          ))}
        </dl>
      ) : (body.trim() || item.files.length > 0) && (
        <div className="bubble">
          <Markdown
            remarkPlugins={
              item.role === "assistant"
                ? [remarkGfm, [downloadLinks, downloads], workbenchLinks]
                : [remarkGfm]
            }
            components={{
              aside: ({ node }) => (
                <a
                  className="siteCard"
                  href={String(node?.properties.dataWorkbench)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Globe size={18} />
                  <span>
                    <strong>{tr("Codex Hub · 工作台")}</strong>
                    <small>{location.host}</small>
                  </span>
                  <ExternalLink size={14} />
                </a>
              ),
              img: ({ node, alt }) => {
                const offset = node?.position?.start.offset;
                const file = item.role === "assistant" && offset !== undefined &&
                  item.files.find(f => f.imageOffset === offset && /^[a-f0-9]{64}$/.test(f.id));
                if (!file) return <span>{alt || tr("图片")}</span>;
                const src = base + "previews/" + file.id;
                return <InlineImage view={view} key={src} src={src} alt={alt || file.name} />;
              },
              a: ({ node, href, children }) => {
                const index = node?.properties.dataDownload;
                const file = typeof index === "string" && downloads[Number(index)];
                if (file) return (
                  <a className="downloadLink" href={base + "files/" + file.id}
                    download={file.name} title={file.name}>
                    <Folder size="1em" strokeWidth={1.6} aria-hidden="true" />
                    {node?.children.length ? children : file.name}
                  </a>
                );
                return href && /^https?:\/\//i.test(href) ? (
                  <a
                    className="chatLink"
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {children}
                  </a>
                ) : (
                  <span>{children}</span>
                );
              },
              table: ({ children }) => (
                <div
                  className="tableScroll"
                  tabIndex={0}
                  role="region"
                  aria-label={tr("表格")}
                >
                  <table>{children}</table>
                </div>
              ),
            }}
          >
            {body}
          </Markdown>
        </div>
      )}
      {parsed && !questionView && parsed.questions.map((question, i) =>
        <WrittenQuestion key={i} question={question} />)}
      {parsed && typeof questionView === "function" &&
        <button type="button" className="reopenQuestion" onClick={questionView}>
          <MessageCircleQuestion size={15} />{tr("重新回答问题")}
        </button>}
    </div>
  );
}

function PlanResult({ item, live }: { item: Item; live: boolean }) {
  const [expanded, setExpanded] = useState(true);
  const [reading, setReading] = useState(false);
  const text = item.displayText ?? item.text;
  function download() {
    const url = URL.createObjectURL(new Blob([text], {type:"text/markdown;charset=utf-8"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = "plan.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="planResult">
    <div className="planToolbar">
      <button className="planToggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <ListChecks size={18} aria-hidden="true" />
        {live ? tr("编写计划") : tr("计划")}
        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      <ReplyCopy text={text} label={tr("复制计划")} />
      <button className="icon" aria-label={tr("下载计划")} title={tr("下载计划")} onClick={download}>
        <Download />
      </button>
      <button className="planOpen" onClick={() => setReading(true)}>
        <Maximize2 size={14} aria-hidden="true" />{tr("打开计划")}
      </button>
    </div>
    {expanded && <Message item={item} />}
    {reading && <Modal title={tr("计划")} className="planReader" close={() => setReading(false)}>
      <Message item={item} />
    </Modal>}
  </div>;
}

function duration(ms?: number | null) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return tr("用时 ") + (minutes ? minutes + tr("分钟 ") : "") + (seconds % 60) + tr("秒");
}

function ActivityGroup({
  items,
  label,
  showProgress,
}: {
  items: Item[];
  label: string;
  showProgress: boolean;
}) {
  const [open, setOpen] = useState(false);
  const progress = showProgress && items.findLast((i) => i.role === "progress");
  return (
    <>
      <details
        className="workLog"
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary>
          {label}
          <ChevronRight className="disclosure" size={13} />
        </summary>
        {open && (
          <div className="workList">
            {items.map((i) =>
              i.role === "progress" ? (
                <Message key={i.id} item={i} />
              ) : i.detail ? (
                <details className="workStep" key={i.id}>
                  <summary>
                    <Terminal size={13} />
                    {activityText(i.text)}
                    <ChevronRight className="disclosure" size={12} />
                  </summary>
                  <pre>{i.detail}</pre>
                </details>
              ) : (
                <div className="stepLabel" key={i.id}>
                  {activityText(i.text)}
                </div>
              ),
            )}
          </div>
        )}
      </details>
      {progress && !open && (
        <Message item={{ ...progress, role: "assistant" }} />
      )}
    </>
  );
}

function FileChanges({
  threadId,
  turnId,
  changes,
  net,
  partial,
}: {
  threadId: string;
  turnId: string;
  changes: ChangedFile[];
  net: boolean;
  partial: boolean;
}) {
  const [all, setAll] = useState(false);
  const [review, setReview] = useState(false);
  const [expanded, setExpanded] = useState(true);
  if (!changes.length) return null;
  const files = new Map<string, ChangedFile>();
  for (const change of changes) {
    const prev = files.get(change.path);
    if (!prev) files.set(change.path, { ...change });
    else {
      prev.added =
        prev.added != null && change.added != null
          ? prev.added + change.added
          : undefined;
      prev.removed =
        prev.removed != null && change.removed != null
          ? prev.removed + change.removed
          : undefined;
    }
  }
  const rows = [...files.values()];
  const countable =
    net && rows.every((f) => f.added != null && f.removed != null);
  return (
    <section className="changeCard" aria-label={tr("文件改动")}>
      <div className="changeHeader">
        <button
          className="changeToggle"
          aria-label={expanded ? tr("折叠文件列表") : tr("展开文件列表")}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <span className="changeIcon">
            <FileDiff size={19} />
          </span>
          <span className="changeHeading">
            <strong>
              {partial ? tr("已载入") : tr("已编辑")}{" "}
              <span className="fileCount">{files.size}</span> {tr("个文件")}
            </strong>
            {countable && (
              <span className="diffCounts">
                <ins>+{rows.reduce((n, f) => n + f.added!, 0)}</ins>
                <del>−{rows.reduce((n, f) => n + f.removed!, 0)}</del>
              </span>
            )}
            {!net && <small>{tr("累计行数")}</small>}
          </span>
        </button>
        <button className="viewChanges" onClick={() => setReview(true)}>
          {tr("查看变更")}
        </button>
      </div>
      {expanded && (
        <>
          <ul>
            {(all ? rows : rows.slice(0, 3)).map((file) => {
              const split = file.path.lastIndexOf("/") + 1;
              return (
                <li key={file.path}>
                  <span className="changePath">
                    <span>{file.path.slice(0, split)}</span>
                    {file.path.slice(split)}
                  </span>
                  {file.added != null && file.removed != null && (
                    <span
                      className="diffCounts"
                      title={net ? tr("本轮净行数") : tr("已载入编辑的累计行数")}
                    >
                      <ins>+{file.added}</ins>
                      <del>−{file.removed}</del>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {files.size > 3 && (
            <button
              className="moreChanges"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? tr("收起文件列表") : tr("再显示 ") + (files.size - 3) + tr(" 个文件")}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          )}
        </>
      )}
      {review && (
        <ChangeReview
          threadId={threadId}
          turnId={turnId}
          close={() => setReview(false)}
        />
      )}
    </section>
  );
}

// Only interpret standalone activity markers. Examples in messages and code stay intact.
function browserCompletionTitle(item: Item): string | undefined {
  if (item.role !== "assistant" && item.role !== "progress") return;
  const text = (item.displayText ?? item.text).trim();
  const match = /^::browser-complete\{title=("(?:[^"\\]|\\.)*")\}$/.exec(text);
  if (!match) return;
  try {
    return JSON.parse(match[1]).trim() || undefined;
  } catch {
    return;
  }
}

type Block = { kind: "message"; item: Item } | { kind: "work"; items: Item[] }
  | { kind: "browser"; id: string; title: string };
const issueText: Record<TurnIssue["kind"], string> = {
  timeout: "模型接口连接超时。",
  connection: "连接模型接口时发生网络错误。",
  unavailable: "模型服务暂时不可用。",
  auth: "模型接口拒绝了认证，请检查接入主机的登录或 API 密钥。",
  rateLimit: "模型接口触发了限流或用量限制。",
  context: "会话内容超出了模型的上下文限制。",
  other: "Codex 处理这条消息时遇到了错误。",
};
const replyWaitMs = 30_000;

export function ConversationTurn({
  turn,
  threadId,
  questionView,
  watchFirstReply = false,
}: {
  turn: Turn;
  threadId: string;
  questionView?: QuestionView;
  watchFirstReply?: boolean;
}) {
  const live = turn.status === "inProgress";
  const ended = ["completed", "failed", "interrupted"].includes(turn.status);
  const waiting = watchFirstReply && live && !turn.currentActivity &&
    !turn.items.some(item => item.role !== "user");
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!waiting || slow) return;
    const start = turn.startedAt && (turn.startedAt < 1e12 ? turn.startedAt * 1000 : turn.startedAt);
    const elapsed = start ? Math.max(0, Date.now() - start) : 0;
    const timer = setTimeout(() => setSlow(true), Math.max(0, replyWaitMs - elapsed));
    return () => clearTimeout(timer);
  }, [waiting, slow, turn.startedAt]);
  const issue = turn.issue;
  const slowReply = !issue && waiting && slow;
  const blocks: Block[] = [];
  for (const item of turn.items) {
    const title = browserCompletionTitle(item);
    if (title) blocks.push({ kind: "browser", id: item.id, title });
    else if (item.role === "tool" || (!live && item.role === "progress")) {
      const prev = blocks.at(-1);
      if (prev?.kind === "work") prev.items.push(item);
      else blocks.push({ kind: "work", items: [item] });
    } else blocks.push({ kind: "message", item });
  }
  const time = duration(turn.durationMs);
  const final = blocks.findLastIndex(
    (b) => b.kind === "message" && b.item.role === "assistant",
  );
  return (
    <section className="turn" data-turn-id={turn.id} aria-label={tr("对话轮次")}>
      {blocks.map((b, index) => {
        if (b.kind === "browser") return (
          <div className="timeLabel browserActivity" key={b.id}>
            <Globe size={14} aria-hidden="true" />{b.title}
          </div>
        );
        if (b.kind === "work") {
          const next = blocks[index + 1];
          const showProgress =
            !live &&
            (!next || (next.kind === "message" && next.item.role === "user"));
          const label = (!live && index === final - 1 && time) || tr("工作记录");
          return (
            <ActivityGroup
              key={b.items[0].id}
              items={b.items}
              label={label}
              showProgress={showProgress}
            />
          );
        }
        return (
          <Fragment key={b.item.id}>
            {!live &&
              index === final &&
              blocks[index - 1]?.kind !== "work" &&
              time && <div className="timeLabel">{time}</div>}
            {b.item.proposedPlan ? <PlanResult item={b.item} live={live} /> :
              <Message item={b.item} questionView={index === final ? questionView : undefined} />}
          </Fragment>
        );
      })}
      {!issue && (turn.status === "failed" || turn.status === "interrupted") && (
        <div className="timeLabel">
          {turn.status === "failed" ? tr("任务失败") : tr("任务已中断")}
        </div>
      )}
      {ended && (
        <FileChanges
          threadId={threadId}
          turnId={turn.id}
          changes={
            turn.fileSummary ?? turn.items.flatMap((i) => i.changes || [])
          }
          net={!!turn.fileSummary}
          partial={!!turn.nextItemCursor}
        />
      )}
      {final >= 0 && blocks[final].kind === "message" && !blocks[final].item.proposedPlan && (
        <ReplyCopy text={replyToCopy((blocks[final] as { item: Item }).item.text)} />
      )}
      {(issue || slowReply) && (
        <div className="turnIssue" data-state={issue && !issue.retrying ? "failed" : "waiting"}
          role={issue && !issue.retrying ? "alert" : "status"}>
          <CircleAlert size={17} aria-hidden="true" />
          <div>
            <strong>{issue ? (issue.retrying ? tr("模型请求异常，正在重试") : tr("本轮任务失败")) : tr("等待模型响应时间较长")}</strong>
            <p>{issue ? tr(issueText[issue.kind]) : tr("Codex 还没有返回首条响应，本轮仍在等待。")}</p>
          </div>
        </div>
      )}
      {live && !issue && !slowReply && (
        <div className="timeLabel" role="status">
          <LoaderCircle className="spin" size={13} aria-hidden="true" />
          <span>{activityText(turn.currentActivity || "正在处理")}</span>
        </div>
      )}
    </section>
  );
}
