import { tr } from "./i18n.ts";
import { useEffect, useState } from "react";
import { useWorkspace } from "./workspace";
import { type RecordedEdit } from "./api";
import { Modal } from "./Modal";

export function ChangeReview({
  threadId,
  turnId,
  close,
}: {
  threadId: string;
  turnId: string;
  close: () => void;
}) {
  const { api } = useWorkspace();
  const [edits, setEdits] = useState<RecordedEdit[]>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [file, setFile] = useState("");
  useEffect(() => {
    let current = true;
    setError("");
    api<{ edits: RecordedEdit[] }>(
      "threads/" +
        encodeURIComponent(threadId) +
        "/turns/" +
        encodeURIComponent(turnId) +
        "/changes",
    )
      .then((result) => {
        if (!current) return;
        setEdits(result.edits);
        setFile(result.edits[0]?.path ?? "");
      })
      .catch((e: Error) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [threadId, turnId, attempt]);
  return (
    <Modal title={tr("本轮文件变更")} className="changeReview" close={close}>
      {error ? (
        <p role="alert">
          {error}{" "}
          <button
            className="viewChanges"
            onClick={() => setAttempt(attempt + 1)}
          >
            {tr("重试")}
          </button>
        </p>
      ) : !edits ? (
        <p role="status">{tr("正在读取变更…")}</p>
      ) : !edits.length ? (
        <p>{tr("这轮对话没有可查看的编辑记录。")}</p>
      ) : (
        <>
          <select
            aria-label={tr("选择变更文件")}
            value={file}
            onChange={(e) => setFile(e.target.value)}
          >
            {[...new Set(edits.map((edit) => edit.path))].map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
          {edits
            .filter((edit) => edit.path === file)
            .map((edit, index) => (
              <div className="editRecord" key={file + index}>
                <h3>
                  {index + 1} ·{" "}
                  {
                    { add: tr("新增文件"), delete: tr("删除文件"), update: tr("修改文件") }[
                      edit.kind
                    ]
                  }
                </h3>
                {edit.text === undefined ? (
                  <p>{tr("此项没有可预览的变更文本。")}</p>
                ) : (
                  <>
                    <pre tabIndex={0} aria-label={tr("变更文本")}>
                      <code>{edit.text || tr("（空文件）")}</code>
                    </pre>
                    {edit.truncated && (
                      <small>{tr("桌面仅提供了部分变更文本。")}</small>
                    )}
                  </>
                )}
              </div>
            ))}
        </>
      )}
    </Modal>
  );
}
