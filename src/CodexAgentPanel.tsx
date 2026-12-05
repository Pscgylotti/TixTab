import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Copy, FolderOpen, GitMerge, Send, Square } from 'lucide-react';
import { copyText } from './clipboard';
import { useAgentAutoMerge, useAgentImages, useAssistantText } from './assistantDrafts';
import {
  pastedImageFiles,
  chatImage,
  checkChatImages,
  type ChatImageAttachment,
} from './chatAttachments';
import ChatImageChip from './ChatImageChip';
import ChatMarkdown from './ChatMarkdown';
import { mergeEdits, revisionOf, type EditBatch, type Choice } from './agentEdits';
import { prepareAgentBatch } from './agentDocumentEdits';
import {
  readAgentResource,
  type AgentDocument,
  type AgentItem,
  type AgentQuestion,
  type AgentState,
  type Args,
} from './codexAgent';
import DictationButton from './DictationButton';
import { t } from './i18n';
import type { Notebook } from './model';

type Proposal = { key: string; batch: EditBatch; fingerprint: string };
type Props = AgentDocument & {
  commit: (expected: Notebook, next: Notebook) => boolean;
  voiceRequest: number;
  voiceSendRequest: number;
  hostDocument?: Document;
  onModels?: () => void;
};
const receipts = new Map<string, { fingerprint: string; text: string }>();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
function DeviceCode({ code }: { code: string }) {
  const [feedback, setFeedback] = useState('');
  return (
    <p className="codex-device-code">
      {t('在浏览器中输入此设备代码')}{' '}
      <span>
        <b>{code}</b>
        <button
          type="button"
          className="icon-button"
          aria-label={t('复制验证码')}
          title={t('复制验证码')}
          onClick={(e) =>
            void copyText(code, e.currentTarget.ownerDocument).then(
              () => setFeedback('已复制'),
              () => setFeedback('复制失败'),
            )
          }
        >
          {feedback === '已复制' ? <Check size={15} /> : <Copy size={15} />}
        </button>
        <small role="status">{feedback && t(feedback)}</small>
      </span>
    </p>
  );
}
export default function CodexAgentPanel(props: Props) {
  const bridge = window.surfaceDesktop?.codexAgent;
  const latest = useRef(props);
  latest.current = props;
  const [state, setState] = useState<AgentState>(),
    [items, setItems] = useState<AgentItem[]>([]);
  const [prompt, setPrompt] = useAssistantText(props.documentId, 'agent'),
    [error, setError] = useState(''),
    [code, setCode] = useState(''),
    [busy, setBusy] = useState(false);
  const [images, changeImages] = useAgentImages(props.documentId, setError);
  const [approvalMode, setApprovalMode] = useAgentAutoMerge(props.documentId);
  const autoMerge = approvalMode === 'auto';
  const autoEnabled = useRef(autoMerge);
  autoEnabled.current = autoMerge;
  const attemptedAutoMerge = useRef('');
  const imageQueue = useRef(Promise.resolve());
  const [pendingPastes, setPendingPastes] = useState(0);
  const [proposals, setProposals] = useState<Proposal[]>([]),
    [choices, setChoices] = useState<Record<number, Choice>>({});
  const [working, setWorking] = useState(false),
    [attempt, setAttempt] = useState(0);
  const [questions, setQuestions] = useState<{ key: string; questions: AgentQuestion[] }[]>([]),
    [answers, setAnswers] = useState<Record<string, string>>({}),
    [sendVoice, setSendVoice] = useState(false);
  const session = useRef(''),
    jobs = useRef(new Map<string, AbortController>()),
    queue = useRef<Proposal[]>([]),
    locking = useRef(false);
  const snapshots = useRef(new Map<string, Notebook>());
  const sheets = useRef(new Map<string, string>());
  const log = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  function enqueue(list: Proposal[]) {
    queue.current = list;
    setProposals(list);
  }
  function clearRequests() {
    for (const job of jobs.current.values()) job.abort();
    jobs.current.clear();
    enqueue([]);
    setChoices({});
    setQuestions([]);
    setAnswers({});
  }
  function remove(key: string) {
    jobs.current.get(key)?.abort();
    jobs.current.delete(key);
    enqueue(queue.current.filter((p) => p.key !== key));
  }
  async function call<R = unknown>(
    action: string,
    data: Args = {},
    viewId = session.current,
  ): Promise<R> {
    if (!bridge) throw Error(t('桌面版中可使用 Agent'));
    const r = await bridge.run({ action, viewId, ...data });
    if (!r.ok) throw Error(r.error || 'Codex CLI error');
    return r.data as R;
  }
  const proposal = proposals[0];
  const preview = useMemo(() => {
    try {
      return proposal ? { result: mergeEdits(props.notebook, proposal.batch, choices) } : null;
    } catch (e) {
      return { error: message(e) };
    }
  }, [props.notebook, proposal, choices]);
  useEffect(() => {
    if (!bridge) return;
    const id = crypto.randomUUID();
    session.current = id;
    let alive = true;
    function account(s: AgentState) {
      if (alive) {
        setState(s);
        setItems(s.items);
      }
    }
    const handle = async (key: string, tool: string, args: Args) => {
      const controller = new AbortController();
      jobs.current.set(key, controller);
      const active = latest.current;
      const reply = (data: Args) => call('tool', { key, ...data }, id);
      try {
        if (tool === 'apply_edits') {
          const fingerprint = JSON.stringify(args),
            existing = receipts.get(JSON.stringify([active.documentId, args.batchId]));
          if (existing) {
            if (existing.fingerprint !== fingerprint)
              throw Error('Batch ID already used with different changes');
            await reply({
              ok: true,
              text: JSON.stringify({
                ...JSON.parse(existing.text),
                replayed: true,
                currentRevision: revisionOf(active.notebook),
              }),
            });
            return;
          }
          const base = snapshots.current.get(String(args.revision)) ?? active.notebook;
          const batch = await prepareAgentBatch(
            base,
            args,
            active.documentId,
            sheets.current,
            controller.signal,
          );
          controller.signal.throwIfAborted();
          enqueue([...queue.current, { key, batch, fingerprint }]);
          return;
        }
        if (!args.documentId || args.documentId === active.documentId) {
          snapshots.current.set(revisionOf(active.notebook), active.notebook);
          if (snapshots.current.size > 3)
            snapshots.current.delete(snapshots.current.keys().next().value!);
        }
        const result = await readAgentResource(tool, args, active, controller.signal);
        controller.signal.throwIfAborted();
        if (tool === 'render_sheet' && 'image' in result && typeof result.image === 'string') {
          const assetId = crypto.randomUUID();
          sheets.current.set(assetId, result.image);
          if (sheets.current.size > 8) sheets.current.delete(sheets.current.keys().next().value!);
          await reply({ ...result, assetId });
        } else await reply(result);
      } catch (e) {
        if (alive && !controller.signal.aborted)
          await reply({ ok: false, text: message(e) }).catch(() => {});
      } finally {
        if (!queue.current.some((p) => p.key === key)) jobs.current.delete(key);
      }
    };
    const off = bridge.onEvent((e) => {
      if (!alive || e.viewId !== id) return;
      switch (e.type) {
        case 'request':
          void handle(e.key, e.tool, e.args);
          break;
        case 'expired':
          remove(e.key);
          setQuestions((q) => q.filter((p) => p.key !== e.key));
          break;
        case 'questions':
          setQuestions((old) => [...old, { key: e.key, questions: e.questions }]);
          break;
        case 'login':
          setCode('');
          if (e.error) setError(e.error);
          else
            void call<AgentState>('refresh', {}, id)
              .then(account)
              .catch((e) => alive && setError(message(e)));
          break;
        case 'delta':
          setItems((old) =>
            old.some((i) => i.id === e.id)
              ? old.map((i) => (i.id === e.id ? { ...i, text: i.text + e.text } : i))
              : [...old, { id: e.id, kind: 'assistant', text: e.text }],
          );
          break;
        case 'item':
          setItems((old) =>
            old.some((i) => i.id === e.item.id)
              ? old.map((i) => (i.id === e.item.id ? e.item : i))
              : [...old, e.item],
          );
          break;
        case 'disconnect':
          setState(undefined);
          setCode('');
        case 'done':
          clearRequests();
          setBusy(false);
          if (e.error) setError(e.error);
          break;
      }
    });
    void call<AgentState>('open', { documentId: props.documentId }, id)
      .then(account)
      .catch((e) => alive && setError(message(e)));
    return () => {
      alive = false;
      off();
      session.current = '';
      clearRequests();
      snapshots.current.clear();
      sheets.current.clear();
      void call('detach', {}, id).catch(() => {});
    };
  }, [bridge, props.documentId, attempt]);
  useEffect(() => {
    if (follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [items]);
  const action = async (fn: () => Promise<void>) => {
    if (locking.current) return;
    locking.current = true;
    setWorking(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      locking.current = false;
      setWorking(false);
    }
  };
  const send = () =>
    void action(async () => {
      if (!state?.account || !images || pendingPastes || (!prompt.trim() && !images.length) || busy)
        return;
      setBusy(true);
      try {
        await call('send', { text: prompt, images: images.map((i) => i.image) });
      } catch (e) {
        setBusy(false);
        throw e;
      }
      setPrompt((old) => (old === prompt ? '' : old));
      if (images.length) {
        const sent = new Set(images.map((i) => i.id));
        await changeImages((old) => old.filter((i) => !sent.has(i.id)));
      }
    });
  useEffect(() => {
    if (sendVoice) {
      setSendVoice(false);
      if (state?.account && !busy) send();
    }
  }, [sendVoice, state?.account, busy]);
  const decide = (apply: boolean, automatic = false) =>
    void action(async () => {
      if (!proposal) return;
      const key = proposal.key,
        view = session.current;
      if (
        !(await call('claim', { key }, view)) ||
        view !== session.current ||
        queue.current[0]?.key !== key
      ) {
        remove(key);
        return;
      }
      if (!apply) {
        remove(key);
        setChoices({});
        await call(
          'tool',
          { key, ok: false, text: 'User declined the batch. Nothing was applied.' },
          view,
        );
        return;
      }
      if (automatic && !autoEnabled.current) return;
      const live = latest.current,
        receiptKey = JSON.stringify([live.documentId, proposal.batch.id]);
      let receipt = receipts.get(receiptKey);
      if (receipt && receipt.fingerprint !== proposal.fingerprint)
        throw Error('Batch ID already used');
      if (!receipt) {
        const merged = mergeEdits(live.notebook, proposal.batch, automatic ? {} : choices);
        if (merged.unresolved) return;
        if (merged.next !== live.notebook && !live.commit(live.notebook, merged.next))
          throw Error(t('工程正在更新，请重新确认'));
        const text = JSON.stringify({
          status: 'reviewed',
          approval: automatic ? 'automatic' : 'manual',
          applied: merged.applied,
          revision: revisionOf(merged.next),
          affectedPageIds: [
            ...new Set(
              proposal.batch.changes.flatMap((c, i) =>
                !merged.rows[i].changed ? [] : c.kind === 'document' ? c.affected : [c.pageId],
              ),
            ),
          ],
          changes: proposal.batch.changes.map((c, i) => ({
            pageId: c.pageId,
            op: c.op,
            result: merged.rows[i].changed
              ? 'applied'
              : merged.rows[i].conflict
                ? 'skipped'
                : 'unchanged',
            id: 'id' in c ? c.id : undefined,
            resolution: merged.rows[i].conflict ? choices[i]?.value : 'merged',
          })),
        });
        receipt = { fingerprint: proposal.fingerprint, text };
        receipts.set(receiptKey, receipt);
        if (receipts.size > 128) receipts.delete(receipts.keys().next().value!);
      }
      remove(key);
      setChoices({});
      await call('tool', { key, ok: true, text: receipt.text }, view);
    });
  useEffect(() => {
    if (!autoMerge) {
      attemptedAutoMerge.current = '';
      return;
    }
    if (
      !proposal ||
      working ||
      locking.current ||
      !preview?.result ||
      preview.result.rows.some((row) => row.conflict) ||
      attemptedAutoMerge.current === proposal.key
    )
      return;
    attemptedAutoMerge.current = proposal.key;
    decide(true, true);
  }, [autoMerge, proposal, preview, working]);
  return (
    <div className="codex-panel">
      <div className="codex-account">
        <strong>{state?.account ?? t('Agent 独立登录')}</strong>
        {state?.account && (
          <button
            type="button"
            className="codex-auto-merge"
            aria-pressed={autoMerge}
            title={t('自动应用可合并的整批修改，有冲突时手动审阅。')}
            onClick={() => setApprovalMode(autoMerge ? '' : 'auto')}
          >
            <GitMerge size={15} /> {t('自动批准合并')}
          </button>
        )}
        {state?.account ? (
          <button
            disabled={busy || working}
            onClick={() =>
              void action(async () => {
                await call('logout');
                const s = await call<AgentState>('refresh');
                setState(s);
                setItems(s.items);
              })
            }
          >
            {t('退出登录')}
          </button>
        ) : state ? (
          <button
            disabled={working}
            onClick={() =>
              void action(async () => {
                if (code) {
                  await call('cancelLogin');
                  setCode('');
                } else {
                  const flow = await call<{ code: string }>('login');
                  setCode(flow.code);
                }
              })
            }
          >
            {t(code ? '取消登录' : '登录 Codex')}
          </button>
        ) : null}
        {state && (
          <button
            className="icon-button"
            title={state.repo}
            aria-label={t('打开 Python 仓库')}
            onClick={() =>
              void action(async () => {
                await call('folder');
              })
            }
          >
            <FolderOpen size={17} />
          </button>
        )}
        {code && <DeviceCode key={code} code={code} />}
      </div>
      <div
        className="chat-messages"
        ref={log}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60;
        }}
      >
        {items.map((i) => (
          <div key={i.id} className={'chat-message ' + i.kind}>
            {['user', 'assistant'].includes(i.kind) ? (
              <>
                <strong>{i.kind === 'user' ? t('你') : 'Codex'}</strong>
                {i.imageCount ? <small>{t('已附加 {0} 张图片', i.imageCount)}</small> : null}
                <ChatMarkdown text={i.text} />
              </>
            ) : i.kind === 'command' ? (
              <details className="codex-command">
                <summary>
                  <ChevronRight size={14} aria-hidden="true" />
                  <span className="codex-command-label">{i.text}</span>
                  <span>{i.status}</span>
                </summary>
                <pre>
                  <code>{i.text}</code>
                </pre>
                {i.detail && <pre>{i.detail}</pre>}
              </details>
            ) : (
              <details>
                <summary>
                  {i.text}{' '}
                  {i.status === 'cancelled'
                    ? t('已取消')
                    : i.status === 'failed'
                      ? t('失败')
                      : i.status}
                </summary>
                {i.status === 'cancelled' ? (
                  <pre>
                    {i.detail && i.detail !== 'Cancelled'
                      ? t(i.detail)
                      : t('此调用已取消，历史记录未注明触发原因。')}
                  </pre>
                ) : i.detail ? (
                  <pre>{i.detail}</pre>
                ) : (
                  i.status === 'failed' && <p>{t('此调用未返回错误详情。')}</p>
                )}
              </details>
            )}
          </div>
        ))}
      </div>
      {questions.slice(0, 1).map((q) => (
        <section key={q.key} className="codex-preview">
          {q.questions.map((item) => {
            const key = q.key + item.id;
            return (
              <fieldset key={key}>
                <legend>{item.question}</legend>
                {item.options?.map((o) => (
                  <label key={o.label} title={o.description}>
                    <input
                      type="radio"
                      name={key}
                      checked={answers[key] === o.label}
                      onChange={() => setAnswers({ ...answers, [key]: o.label })}
                    />
                    {o.label}
                  </label>
                ))}
                {(item.isOther || !item.options?.length) && (
                  <input
                    aria-label={item.question}
                    type={item.isSecret ? 'password' : 'text'}
                    value={answers[key] ?? ''}
                    onChange={(e) => setAnswers({ ...answers, [key]: e.target.value })}
                  />
                )}
              </fieldset>
            );
          })}
          <button
            disabled={working || q.questions.some((item) => !answers[q.key + item.id]?.trim())}
            onClick={() =>
              void action(async () => {
                await call('answer', {
                  key: q.key,
                  answers: Object.fromEntries(
                    q.questions.map((i) => [i.id, answers[q.key + i.id]]),
                  ),
                });
                setQuestions((old) => old.filter((p) => p.key !== q.key));
                setAnswers((old) =>
                  Object.fromEntries(Object.entries(old).filter(([k]) => !k.startsWith(q.key))),
                );
              })
            }
          >
            {t('发送')}
          </button>
        </section>
      ))}
      {proposal && (
        <section className="codex-preview" aria-label={t('工程修改预览')}>
          <strong>
            {t('工程修改预览')} · {proposal.batch.changes.length}
          </strong>
          {preview?.error && <p role="alert">{preview.error}</p>}
          {preview?.result?.rows.map((row, i) => {
            const page = (
              preview.result?.next.pages.some((p) => p.id === row.pageId)
                ? preview.result.next
                : props.notebook
            ).pages.findIndex((p) => p.id === row.pageId);
            const name =
              page >= 0
                ? t('第 {0} 页', page + 1)
                : (props.notebook.scratchPapers?.find((s) => s.page.id === row.pageId)?.name ??
                  t('已删除的页面'));
            const choice = choices[i]?.signature === row.signature ? choices[i].value : undefined;
            return (
              <article key={proposal.key + i}>
                <b>
                  {name} · {row.label}
                </b>
                {proposal.batch.changes[i].kind === 'document' && (
                  <div className="codex-edit-images">
                    {proposal.batch.changes[i].beforePreview && (
                      <figure>
                        <figcaption>{t('修改前')}</figcaption>
                        <img
                          className="codex-sheet-preview"
                          src={proposal.batch.changes[i].beforePreview}
                          alt={t('修改前')}
                        />
                      </figure>
                    )}
                    {proposal.batch.changes[i].preview && (
                      <figure>
                        {proposal.batch.changes[i].beforePreview && (
                          <figcaption>{t('修改后')}</figcaption>
                        )}
                        <img
                          className="codex-sheet-preview"
                          src={proposal.batch.changes[i].preview}
                          alt={row.label}
                        />
                      </figure>
                    )}
                  </div>
                )}
                {proposal.batch.changes[i].kind === 'sheet' && (
                  <img
                    className="codex-sheet-preview"
                    src={proposal.batch.changes[i].image.data}
                    alt={t('插入缩略图拼图')}
                  />
                )}
                {row.conflict ? (
                  <>
                    <small>{t('需要选择')}</small>
                    <p>
                      {t('原内容')} · {row.before ?? '—'}
                    </p>
                    <label>
                      <input
                        type="radio"
                        name={proposal.key + i}
                        checked={choice === 'mine'}
                        onChange={() =>
                          setChoices({
                            ...choices,
                            [i]: { signature: row.signature, value: 'mine' },
                          })
                        }
                      />
                      {t('保留我的修改')} · {row.mine ?? t('已删除')}
                    </label>
                    {row.missingPage ? (
                      <p>{row.blockReason ?? t('目标页面已删除，可跳过此项或拒绝整批。')}</p>
                    ) : (
                      <label>
                        <input
                          type="radio"
                          name={proposal.key + i}
                          checked={choice === 'agent'}
                          onChange={() =>
                            setChoices({
                              ...choices,
                              [i]: { signature: row.signature, value: 'agent' },
                            })
                          }
                        />
                        {t('采用 Agent 修改')} · {row.after ?? t('已删除')}
                      </label>
                    )}
                  </>
                ) : (
                  <>
                    {row.before !== undefined && <del>{row.mine ?? row.before}</del>}
                    {row.mine !== row.before && <small>{t('已自动合并')}</small>}
                    <p>{row.after ?? t('已删除')}</p>
                  </>
                )}
              </article>
            );
          })}
          <footer>
            <button disabled={working} onClick={() => decide(false)}>
              {t('拒绝整批')}
            </button>
            <button
              className="primary"
              disabled={working || !preview?.result || !!preview.result.unresolved}
              onClick={() => decide(true)}
            >
              {t('应用修改')}
            </button>
          </footer>
        </section>
      )}
      <div
        className="chat-compose"
        onPaste={(e) => {
          const files = pastedImageFiles(e.clipboardData);
          if (!files.length) return;
          e.preventDefault();
          e.stopPropagation();
          const view = session.current;
          setPendingPastes((n) => n + 1);
          imageQueue.current = imageQueue.current
            .then(async () => {
              if (view !== session.current) return;
              checkChatImages(files.map(() => ''));
              const added: ChatImageAttachment[] = [];
              for (const file of files) {
                try {
                  added.push(await chatImage(file));
                } catch (e) {
                  throw Error(
                    message(e) === 'image-invalid' || e instanceof DOMException
                      ? t('无法读取图片，请选择 PNG、JPEG、WebP 或 SVG 图片。')
                      : message(e),
                  );
                }
              }
              if (view !== session.current) return;
              await changeImages((old) => {
                const next = [...old, ...added];
                checkChatImages(next.map((i) => i.image));
                return next;
              });
            })
            .catch((e) => {
              if (view === session.current) setError(message(e));
            })
            .finally(() => setPendingPastes((n) => n - 1));
        }}
      >
        {error && <p role="alert">{error}</p>}
        {!state && bridge && error && (
          <button
            onClick={() => {
              setError('');
              setAttempt((a) => a + 1);
            }}
          >
            {t('重试')}
          </button>
        )}
        {!bridge && <p>{t('桌面版中可使用 Agent')}</p>}
        {!!images?.length && (
          <div className="chat-attachments" aria-label={t('待发送附件')}>
            {images.map((image) => (
              <ChatImageChip
                key={image.id}
                image={image}
                disabled={working}
                onRemove={() =>
                  void action(() => changeImages((old) => old.filter((i) => i.id !== image.id)))
                }
              />
            ))}
          </div>
        )}
        <textarea
          aria-label={t('给 Agent 发消息')}
          maxLength={32000}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="chat-send-row">
          <DictationButton
            disabled={working || busy}
            hostDocument={props.hostDocument}
            onModels={props.onModels}
            toggleRequest={props.voiceRequest}
            sendRequest={props.voiceSendRequest}
            onShortcutFinished={() => setSendVoice(true)}
            onText={(s) => setPrompt((old) => (old + (old ? '\n' : '') + s).slice(0, 32000))}
            onStatus={setError}
          />
          {busy ? (
            <button
              disabled={working}
              aria-label={t('停止')}
              onClick={() =>
                void action(async () => {
                  clearRequests();
                  await call('stop');
                })
              }
            >
              <Square size={16} />
            </button>
          ) : (
            <button
              disabled={
                working ||
                !!pendingPastes ||
                !state?.account ||
                !images ||
                (!prompt.trim() && !images.length)
              }
              aria-label={t('发送')}
              onClick={send}
            >
              <Send size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
