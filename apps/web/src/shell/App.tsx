import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Plus,
  SlidersHorizontal,
  ArrowUp,
  FileText,
  Briefcase,
  Check,
  LoaderCircle,
  Bell,
  ChevronRight,
  Leaf,
  RefreshCw,
  Download,
  Link2,
} from 'lucide-react';
import { PaochiClient, ApiError, type State } from '../../../../packages/sdk/src/index.js';
import type { Subject } from '../../../../packages/contracts/src/common/index.js';
import type { Card } from '../../../../packages/contracts/src/interaction/index.js';
import { Modal, Pill } from '../../../../packages/ui/src/index.js';
import { DecisionCard } from '../cards/DecisionCard.js';
import { ApplicationPanel } from '../cards/ApplicationPanel.js';
import { saveText, openUrl } from '../platform/index.js';

const labels: Record<string, string> = {
  QUEUED: '等待处理',
  RUNNING: '正在处理',
  WAITING_INPUT: '等你决定',
  SUCCEEDED: '已完成',
  FAILED: '需要重试',
  CANCELLED: '已取消',
  PREPARING: '准备材料',
  NEEDS_REVIEW: '材料待检查',
  READY: '材料就绪',
  AWAITING_CONFIRMATION: '等待提交确认',
  COMPLETED: '已记录',
  APPLIED: '已投递',
  TEST: '笔试',
  INTERVIEW: '面试',
  OFFER: '录用',
  REJECTED: '已拒绝',
  WITHDRAWN: '已撤回',
  HIGH: '值得优先看看',
  MEDIUM: '值得了解',
  LOW: '可再考虑',
  LIKE: '喜欢',
  DISLIKE: '不喜欢',
  MIXED: '继续比较',
  UNRATED: '待评价',
  UNDECIDED: '待决定',
  ACCEPTED: '已接受',
  DECLINED: '已拒绝',
  EXPIRED: '已过期',
};
const pretty = (v: string) => labels[v] ?? v;
const unknown = { status: 'unknown' as const };
export function App() {
  const [client] = useState(
    () =>
      new PaochiClient(
        localStorage.getItem('paochi.base') ?? '',
        localStorage.getItem('paochi.token') ?? '',
      ),
  );
  const [connected, setConnected] = useState(!!localStorage.getItem('paochi.token'));
  const isLocal =
    !!window.paochi || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const [connectionMode, setConnectionMode] = useState<'local' | 'pair'>(
    isLocal ? 'local' : 'pair',
  );
  const [connecting, setConnecting] = useState(!localStorage.getItem('paochi.token'));
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [state, setState] = useState<State>();
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Subject>();
  const [modal, setModal] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const verificationBusy = useRef<{ current: boolean; sending?: boolean;
    pending?: ReturnType<PaochiClient['verifyBrowserSubmission']> }>({ current: false });
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{ card: Card; option: Card['options'][number] } | null>(
    null,
  );
  const [streamText, setStreamText] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [pairBase, setPairBase] = useState(client.base);
  const [pairInput, setPairInput] = useState('');
  const [reason, setReason] = useState('');
  const [feedbackScope, setFeedbackScope] = useState('SUBJECT');
  const textRef = useRef<HTMLTextAreaElement>(null);
  const refresh = useCallback(async () => {
    try {
      setState(await client.state());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'DEVICE_REQUIRED') setConnected(false);
      setError(e instanceof Error ? e.message : '连接失败');
    }
  }, [client]);
  useEffect(() => {
    if (connected) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    let active = true;
    setConnecting(true);
    setError('');
    void client
      .request<{ token: string; deviceId: string }>(
        'devices/bootstrap',
        {
          kind: window.paochi ? 'WINDOWS' : 'WEB',
        },
        { signal: controller.signal },
      )
      .then((data) => {
        if (!active) return;
        client.setToken(data.token);
        localStorage.setItem('paochi.token', data.token);
        setConnected(true);
        setError('');
      })
      .catch((e) => {
        if (!active) return;
        if (e instanceof ApiError && e.code === 'LOCAL_ONLY') setConnectionMode('pair');
        else setError(e instanceof Error ? e.message : '无法连接本机服务');
      })
      .finally(() => {
        clearTimeout(timeout);
        if (active) setConnecting(false);
      });
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [client, connected, connectionAttempt]);
  useEffect(() => {
    if (!connected) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [connected, refresh]);
  useEffect(() => {
    if (!window.paochi || !connected) return;
    const timer = setInterval(
      () =>
        void client
          .request<
            Array<{ notification: { title: string; subject: Subject }; delivery: { id: string } }>
          >('notifications/deliveries')
          .then(async (deliveries) => {
            for (const d of deliveries) {
              const sent = await window.paochi!.notify(
                '泡池 · 求职提醒',
                d.notification.title,
                d.notification.subject.id,
              );
              await client.request(`notifications/deliveries/${d.delivery.id}`, { sent });
            }
          })
          .catch(() => {}),
      5000,
    );
    return () => clearInterval(timer);
  }, [client, connected]);
  useEffect(
    () =>
      window.paochi?.onNotification((id) => {
        const card = state?.cards.find((c) => c.subject.id === id && c.status === 'OPEN');
        if (card) setSelected(card.subject);
      }),
    [state?.cards],
  );
  const activeCards = state?.cards.filter((c) => c.status === 'OPEN') ?? [];
  const current =
    selected ??
    activeCards[0]?.subject ??
    state?.applicationV2?.cards.find(c => c.status === 'OPEN')?.subject ??
    (state?.opportunities[0]
      ? {
          kind: 'opportunity' as const,
          id: state.opportunities[0].id,
          version: state.opportunities[0].version,
        }
      : state?.jobs[0]
        ? { kind: 'job' as const, id: state.jobs[0].id, version: state.jobs[0].version }
        : undefined);
  const card = activeCards.find(
    (c) => c.subject.kind === current?.kind && c.subject.id === current.id,
  );
  useEffect(() => {
    if (!connected) return;
    const presence = () => {
      const visible = document.visibilityState === 'visible';
      void client
        .request('devices/presence', { subjectId: visible ? current?.id : undefined })
        .catch((e) => {
          if (e instanceof ApiError && e.code === 'DEVICE_REQUIRED') setConnected(false);
        });
      if (visible)
        for (const notification of state?.notifications.filter(
          (n) => n.subject.id === current?.id && !n.seenAt,
        ) ?? [])
          void client.command(`notifications/${notification.id}/read`, {}).catch(() => {});
    };
    presence();
    document.addEventListener('visibilitychange', presence);
    const timer = setInterval(presence, 20000);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', presence);
    };
  }, [client, connected, current?.id, card?.id]);
  const opportunity =
    state?.opportunities.find((o) => o.id === current?.id) ??
    (current?.kind === 'job'
      ? state?.opportunities.find((o) => o.jobId === current.id)
      : undefined);
  const task = state?.tasks.find((t) => t.id === current?.id);
  const submission = state?.applicationV2?.results.filter(r => r.binding.taskId === task?.id).at(-1);
  const challengeId = task && !['COMPLETED', 'CANCELLED', 'FAILED'].includes(task.status) &&
    submission?.status === 'WAITING_VERIFICATION' ? submission.challengeId : undefined;
  const submissionUnknown = task && !['COMPLETED', 'CANCELLED', 'FAILED'].includes(task.status) && submission?.status === 'UNKNOWN';
  useEffect(() => {
    setVerificationCode('');
  }, [current?.kind, current?.id, challengeId]);
  const application = state?.applications.find((a) => a.id === current?.id);
  const offer = state?.offers.find((o) => o.id === current?.id);
  const jobId =
    opportunity?.jobId ??
    task?.jobId ??
    application?.jobId ??
    (current?.kind === 'job' ? current.id : undefined) ??
    (offer ? state?.applications.find((a) => a.id === offer.applicationId)?.jobId : undefined);
  const job = state?.jobs.find((j) => j.id === jobId);
  const artifact = state?.artifacts.find((a) => a.id === task?.artifactId);
  const boundTaskId =
    task?.id ??
    application?.taskId ??
    (offer ? state?.applications.find((a) => a.id === offer.applicationId)?.taskId : undefined);
  const session = state?.sessions.find(
    (s) =>
      (s.subject.id === current?.id && s.subject.kind === current?.kind) ||
      (!!boundTaskId && s.subject.kind === 'task' && s.subject.id === boundTaskId),
  );
  const activeWork = challengeId || submissionUnknown || task?.status === 'COMPLETED' ? undefined : state?.workItems.find(
    (w) => w.subject.id === current?.id && ['QUEUED', 'RUNNING'].includes(w.status),
  );
  const activeRun = state?.runs.find(
    (r) => r.id === activeWork?.lastRunId && r.status === 'RUNNING',
  );
  const unread = state?.notifications.filter((n) => !n.handledAt).length ?? 0;
  useEffect(() => {
    setStreamText('');
    if (!activeRun) return;
    const ctl = new AbortController();
    void client
      .subscribeRun(activeRun.id, ctl.signal, (event) => {
        if (event.type === 'TEXT_MESSAGE_CONTENT' || event.type === 'TEXT_MESSAGE_CHUNK')
          setStreamText((t) => (t + String(event.delta ?? '')).slice(-10000));
        if (event.type === 'CUSTOM' && event.name === 'message-snapshot')
          setStreamText(String((event.value as { text: string }).text ?? ''));
      })
      .catch(() => {});
    return () => ctl.abort();
  }, [activeRun?.id, client]);
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }
  function select(s: Subject) {
    setVerificationCode('');
    if (current && !challengeId) setDrafts((d) => ({ ...d, [`${current.kind}:${current.id}`]: text }));
    setText(drafts[`${s.kind}:${s.id}`] ?? '');
    setSelected(s);
  }
  async function respond(c: Card, option: Card['options'][number], confirmed = false, notes = '') {
    await client.command(
      `interactions/${c.id}/respond`,
      { optionId: option.id, confirmed, text: notes || undefined, scope: feedbackScope },
      c.version,
    );
  }
  function choose(option: Card['options'][number]) {
    if (!card) return;
    if (
      option.requiresConfirmation ||
      ['like', 'dislike', 'offer_like', 'offer_dislike', 'offer_mixed'].includes(option.intent)
    ) {
      setPending({ card, option });
      setReason('');
      setFeedbackScope('SUBJECT');
    } else void act(() => respond(card, option));
  }
  async function submitVerification(code: string) {
    if (!challengeId || !task || busy || verificationBusy.current.sending || !code.trim()) return;
    let secret = code.trim();
    const taskId = task.id, expectedChallenge = challengeId;
    verificationBusy.current.sending = true;
    setVerificationCode('');
    try {
      await act(async () => {
        const pending = verificationBusy.current.pending;
        if (pending) {
          const checked = await pending;
          if (checked.status !== 'WAITING_VERIFICATION' || checked.challengeId !== expectedChallenge) {
            setError(checked.status === 'SUCCEEDED' ? '网站已确认提交，无需再发送验证码' : '验证码挑战已变化，请核对当前结果后重新输入');
            return;
          }
        }
        verificationBusy.current.current = true;
        const checked = await client.verification(taskId, expectedChallenge, secret);
        if (checked.status === 'WAITING_VERIFICATION') setError('验证码未通过，请重新输入邮箱验证码');
      });
    } finally {
      secret = '';
      verificationBusy.current.current = false;
      verificationBusy.current.sending = false;
    }
  }
  async function submitText() {
    if (submissionUnknown) return;
    if (challengeId && task) {
      await submitVerification(verificationCode);
      return;
    }
    if (!text.trim()) return;
    const message = text;
    await act(async () => {
      if (card?.kind === 'clarification' && card.payload.applicationV2 === true) await client.command(`interactions/${card.id}/respond`, { text: message }, card.version);
      else await client.message(message, current);
      setText('');
    });
  }
  const field = (value: { status: string; value?: string | number }) =>
    value.status === 'known' ? String(value.value) : '待了解';
  if (!connected)
    return (
      <div className="connect-page">
        <Leaf size={42} />
        {connectionMode === 'local' ? (
          <>
            <h1>{connecting ? '正在连接本机泡池' : '本机服务连接失败'}</h1>
            <p>{connecting ? '连接成功后自动进入工作区。' : '启动服务后，点击重试连接。'}</p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="connection-actions">
              <button
                className="solid"
                disabled={connecting}
                onClick={() => setConnectionAttempt((n) => n + 1)}
              >
                {connecting ? '正在连接…' : '重试连接'}
              </button>
              <button
                onClick={() => {
                  setConnectionMode('pair');
                  setError('');
                }}
              >
                连接其他电脑
              </button>
            </div>
          </>
        ) : (
          <>
            <h1>连接你的泡池</h1>
            <p>在运行泡池的电脑上生成配对码，再填写下方信息。</p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  const connection = new PaochiClient(pairBase);
                  const data = await connection.request<{ token: string }>('devices/pair', {
                    code: pairInput,
                    name: '浏览器',
                    kind: 'WEB',
                  });
                  localStorage.setItem('paochi.base', pairBase);
                  localStorage.setItem('paochi.token', data.token);
                  location.reload();
                });
              }}
            >
              <label>
                实例地址
                <input
                  value={pairBase}
                  onChange={(e) => setPairBase(e.target.value)}
                  placeholder="留空使用当前实例"
                />
              </label>
              <label>
                配对码
                <input
                  value={pairInput}
                  onChange={(e) => setPairInput(e.target.value)}
                  inputMode="numeric"
                />
              </label>
              <button className="solid" disabled={busy}>
                连接实例
              </button>
            </form>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {isLocal && (
              <button
                onClick={() => {
                  setConnectionMode('local');
                  setConnectionAttempt((n) => n + 1);
                }}
              >
                返回本机连接
              </button>
            )}
          </>
        )}
      </div>
    );
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">
            <Leaf size={23} />
          </div>
          <div>
            泡池<span>个人求职 Agent</span>
          </div>
        </div>
        <div className="workspace-label">
          你的求职工作区 <span className="online-dot" />
        </div>
        <button className="inbox-head" onClick={() => setModal('inbox')}>
          <Bell size={17} />
          待处理<span>{unread}</span>
        </button>
        <div className="section-label">当前事项</div>
        <nav className="subject-list">
          {activeCards
            .slice(-30)
            .reverse()
            .map((c) => (
              <button
                key={c.id}
                className={current?.id === c.subject.id ? 'subject active' : 'subject'}
                onClick={() => select(c.subject)}
              >
                <span className="subject-dot" />
                <span>
                  {c.title}
                  <small>
                    {c.subject.kind === 'task'
                      ? '材料待检查'
                      : c.subject.kind === 'offer'
                        ? '录用条件'
                        : c.kind === 'clarification'
                          ? '一个待确认条件'
                          : '等待你的选择'}
                  </small>
                </span>
                <ChevronRight size={14} />
              </button>
            ))}
          {state?.jobs
            .filter((j) => !state.opportunities.some((o) => o.jobId === j.id))
            .slice(0, 10)
            .map((j) => (
              <button
                className="subject"
                key={j.id}
                onClick={() => select({ kind: 'job', id: j.id, version: j.version })}
              >
                <Briefcase size={16} />
                <span>
                  {j.title}
                  <small>等待判断</small>
                </span>
              </button>
            ))}
          {state?.tasks
            .filter((t) => t.status === 'READY' || t.status === 'AWAITING_CONFIRMATION' || state.applicationV2?.materials.some(a => a.taskId === t.id))
            .map((t) => (
              <button
                className="subject"
                key={t.id}
                onClick={() => select({ kind: 'task', id: t.id, version: t.version })}
              >
                <FileText size={16} />
                <span>
                  {state.jobs.find((j) => j.id === t.jobId)?.title}
                  <small>{pretty(t.status)}</small>
                </span>
              </button>
            ))}
          {state?.applications.map((a) => (
            <button
              className="subject"
              key={a.id}
              onClick={() => select({ kind: 'application', id: a.id, version: a.version })}
            >
              <Briefcase size={16} />
              <span>
                {state.jobs.find((j) => j.id === a.jobId)?.title}
                <small>{pretty(a.status)}</small>
              </span>
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button onClick={() => setModal('profile')}>
            <FileText size={16} />
            职业资料
          </button>
          <button onClick={() => setModal('job')}>
            <Plus size={16} />
            导入机会
          </button>
          <button onClick={() => setModal('settings')}>
            <SlidersHorizontal size={16} />
            设置与连接
          </button>
          <div className="service-status">
            <span className="online-dot" />
            个人实例已连接
          </div>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <div>
            CAREER WORKSPACE <span>/</span> 你的下一步
          </div>
          <button
            className="icon-button"
            onClick={() => void act(() => client.command('triggers/scan'))}
            title="检查岗位来源"
          >
            <RefreshCw size={17} />
          </button>
        </header>
        <div className="main-content">
          <div className="page-intro">
            <div className="eyebrow">一点方向，持续向前</div>
            <h1>
              {offer
                ? '一起看看这份录用。'
                : task
                  ? '把准备，变成下一步。'
                  : application
                    ? '让每一次申请有进展。'
                    : '下一份机会，值得认真看看。'}
            </h1>
            <p>Agent 整理线索与材料，你来决定去向。</p>
          </div>
          {!challengeId && !submissionUnknown && (!state?.modelConfigured || state.modelReady === false) && (
            <div className="setup-banner">
              <Leaf size={20} />
              <div>
                <strong>
                  {state?.modelError
                    ? '模型连接失败，后台处理已暂停'
                    : state?.modelConfigured
                      ? '正在验证模型连接'
                      : '先连接你的模型'}
                </strong>
                <p>
                  {state?.modelError ??
                    (state?.modelConfigured
                      ? '连接验证成功后开始处理。'
                      : '在“设置与连接”中填写模型连接信息，验证成功后开始处理。')}
                </p>
              </div>
            </div>
          )}
          {error && (
            <div className="error" role="alert">
              {error}
              <button onClick={() => setError('')}>×</button>
            </div>
          )}
          {job && (
            <section className="opportunity-panel">
              <div className="panel-top">
                <Pill tone="green">
                  {opportunity
                    ? pretty(opportunity.assessment.value)
                    : task
                      ? '材料准备'
                      : '申请跟进'}
                </Pill>
                <span>{job.company}</span>
              </div>
              <h2>{job.title}</h2>
              <div className="job-meta">
                <span>{field(job.location)}</span>
                <span>{field(job.salary)}</span>
                <span>{job.sourceId === 'manual' ? '手动导入' : '公开来源'}</span>
              </div>
              {opportunity && (
                <div className="insight-grid">
                  <div>
                    <div className="section-label">值得了解的理由</div>
                    {opportunity.assessment.reasons.map((r, i) => (
                      <p key={i}>
                        <Check size={14} />
                        {r}
                      </p>
                    ))}
                  </div>
                  <div>
                    <div className="section-label">还需要了解</div>
                    {[...opportunity.assessment.gaps, ...opportunity.assessment.unknowns].map(
                      (r, i) => (
                        <p key={i}>{r}</p>
                      ),
                    )}
                  </div>
                </div>
              )}
              <details>
                <summary>岗位原文与来源</summary>
                <p className="prewrap">{job.text}</p>
                {job.url && (
                  <button className="text-link" onClick={() => void act(() => openUrl(job.url!))}>
                    查看原站 <ArrowUpRight size={14} />
                  </button>
                )}
              </details>
            </section>
          )}
          {offer && (
            <section className="opportunity-panel">
              <Pill>正式录用</Pill>
              <h2>{offer.title}</h2>
              <div className="offer-grid">
                {Object.entries(offer.conditions).map(([k, v]) => (
                  <div key={k}>
                    <span>
                      {
                        {
                          location: '地点',
                          salary: '薪资',
                          salaryAmount: '明确金额',
                          currency: '币种',
                          period: '周期',
                          workMode: '工作方式',
                          startDate: '入职时间',
                          deadline: '答复截止',
                        }[k]
                      }
                    </span>
                    <strong>{field(v)}</strong>
                  </div>
                ))}
              </div>
              <p>
                态度：{pretty(offer.attitude)}　决定：{pretty(offer.decision)}
              </p>
              {offer.reasons.length > 0 && <p>{offer.reasons.join('；')}</p>}
            </section>
          )}
          {task && state?.applicationV2?.materials.some(a => a.taskId === task.id) && <ApplicationPanel client={client} state={state} task={task} busy={busy} act={act} verificationBusy={verificationBusy.current} submitVerification={submitVerification} />}
          {artifact && (
            <section className="artifact-panel">
              <div className="panel-top">
                <h3>申请材料草稿</h3>
                <button
                  className="text-link"
                  onClick={() => void act(() => saveText(artifact.text, '申请材料.txt'))}
                >
                  <Download size={15} />
                  保存材料
                </button>
              </div>
              <p className="prewrap">{artifact.text}</p>
              {artifact.missing.length > 0 && (
                <div className="missing">待补充：{artifact.missing.join('、')}</div>
              )}
              <button className="outline" onClick={() => setModal('artifact')}>
                编辑材料与缺失项
              </button>
            </section>
          )}
          {task?.status === 'READY' && !state?.applicationV2?.materials.some(a => a.taskId === task.id) && (
            <button
              className="solid open-application"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const out = await client.command<{ url: string }>(
                    `tasks/${task.id}/open`,
                    {},
                    task.version,
                  );
                  await openUrl(out.url);
                })
              }
            >
              打开申请页面 <ArrowUpRight size={16} />
            </button>
          )}
          {application && (
            <div className="application-actions">
              <Pill tone="green">{pretty(application.status)}</Pill>
              <button className="outline" onClick={() => setModal('progress')}>
                记录进展
              </button>
              <button className="outline" onClick={() => setModal('offer')}>
                录入正式 Offer
              </button>
              <div className="timeline">
                {application.history.map((h, i) => (
                  <p key={i}>
                    <span>{new Date(h.at).toLocaleDateString()}</span>
                    {pretty(h.status)} · {h.text}
                  </p>
                ))}
              </div>
            </div>
          )}
          {card && <DecisionCard card={card} busy={busy} onChoose={choose} />}
          {current &&
            state?.cards.some((c) => c.subject.id === current.id && c.status !== 'OPEN') && (
              <details className="agent-reply">
                <summary>查看已处理的选项卡</summary>
                {state.cards
                  .filter((c) => c.subject.id === current.id && c.status !== 'OPEN')
                  .slice()
                  .reverse()
                  .map((c) => {
                    const response = state.responses.find((r) => r.cardId === c.id);
                    return (
                      <section key={c.id}>
                        <h4>
                          {c.title} ·{' '}
                          {
                            {
                              ANSWERED: '已回答',
                              STALE: '内容已更新',
                              CANCELLED: '已取消',
                              DISMISSED: '已关闭',
                            }[c.status as 'ANSWERED' | 'STALE' | 'CANCELLED' | 'DISMISSED']
                          }
                        </h4>
                        <p>{c.explanation}</p>
                        {response && (
                          <p>
                            你的选择：
                            {c.options.find((o) => o.id === response.optionId)?.label ?? '文字补充'}
                            {response.text && ` · ${response.text}`}
                          </p>
                        )}
                      </section>
                    );
                  })}
              </details>
            )}
          {!current && (
            <section className="empty-panel">
              <div className="empty-icon">
                <Leaf size={36} />
              </div>
              <h2>从你的经历，找到合适的方向。</h2>
              <p>添加职业资料，再放入一个真实岗位。Agent 会整理匹配理由，并给你清晰的选项。</p>
              <div className="choices">
                <button className="solid" onClick={() => setModal('profile')}>
                  添加职业资料 <Plus size={16} />
                </button>
                <button className="outline" onClick={() => setModal('job')}>
                  导入岗位
                </button>
              </div>
            </section>
          )}
          {activeWork && (
            <div className="running">
              <LoaderCircle size={16} className="spin" />
              <span>
                {state?.modelError
                  ? '工作已暂停，请检查模型连接'
                  : state?.modelReady === false
                    ? '工作已排队，等待模型连接验证'
                    : state?.modelConfigured
                      ? pretty(activeWork.status)
                      : '工作已排队，等待模型配置'}
              </span>
              <button
                onClick={() =>
                  void act(() =>
                    client.command(`work-items/${activeWork.id}/cancel`, {}, activeWork.version),
                  )
                }
              >
                取消
              </button>
            </div>
          )}
          {streamText && <div className="agent-reply prewrap">{streamText}</div>}
          {session &&
            state?.messages
              .filter((m) => m.sessionId === session.id)
              .slice(-6)
              .map((m) => (
                <div className={`message ${m.role}`} key={m.id}>
                  <span>{m.role === 'user' ? '你' : 'Agent'}</span>
                  <p className="prewrap">{m.text}</p>
                </div>
              ))}
          <section className="compose">
            <div className="compose-context">
              <span className="online-dot" />
              {submissionUnknown ? '提交结果待核实，请先核实网站结果' : challengeId ? '输入邮箱验证码，发送后验证并继续提交' : current
                ? `针对${offer ? '这份 Offer' : task ? '这份材料' : application ? '这次申请' : '当前事项'}补充`
                : '与 Agent 讨论求职目标'}
              <button
                onClick={() => {
                  select({ kind: 'conversation', id: 'global', version: 0 });
                }}
              >
                全局对话
              </button>
            </div>
            <textarea
              ref={textRef}
              aria-label={challengeId ? '对话验证码' : '对话输入'}
              value={submissionUnknown ? '' : challengeId ? verificationCode : text}
              onChange={(e) => challengeId ? setVerificationCode(e.target.value) : setText(e.target.value)}
              autoComplete={challengeId ? 'off' : undefined}
              spellCheck={challengeId ? false : undefined}
              maxLength={challengeId ? 128 : undefined}
              disabled={submissionUnknown || (challengeId ? busy : undefined)}
              placeholder={submissionUnknown ? '请点击“我已在浏览器完成，核实结果”' : challengeId ? '输入邮箱验证码本身' : '也可以说说你的想法，例如：这次可以接受，但以后还是优先深圳。'}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void submitText();
                }
              }}
            />
            <div className="compose-footer">
              <span>{submissionUnknown ? '仅核实网站结果，不再次提交' : challengeId ? '验证码仅用于本次验证，不保存到对话' : '选项优先 · 文字补充'}{!submissionUnknown && '　Ctrl + Enter 发送'}</span>
              <button
                aria-label={challengeId ? '发送验证码' : '发送补充'}
                disabled={busy || submissionUnknown || !(challengeId ? verificationCode : text).trim()}
                onClick={() => void submitText()}
              >
                <ArrowUp size={18} />
              </button>
            </div>
          </section>
          <footer className="workspace-footer">
            <span>保存上下文，持续向前</span>
            <span>
              {state?.sources[0]?.lastSuccessAt
                ? `来源检查 ${new Date(state.sources[0].lastSuccessAt).toLocaleTimeString()}`
                : '来源尚未完成检查'}
            </span>
          </footer>
          {state?.sources.some((s) => s.error) && (
            <p className="source-error">
              来源暂不可用：{state.sources.find((s) => s.error)?.error}
            </p>
          )}
        </div>
      </main>
      {pending && (
        <Modal
          title={pending.option.requiresConfirmation ? '确认这一步' : '说说你的判断'}
          onClose={() => setPending(null)}
        >
          <p>
            {pending.option.label} · {pending.card.title}
          </p>
          <label>
            原因或补充（可选）
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="工作内容、地点、薪资，或其他影响判断的条件"
            />
          </label>
          {['like', 'dislike'].includes(pending.option.intent) && (
            <label>
              作用范围
              <select value={feedbackScope} onChange={(e) => setFeedbackScope(e.target.value)}>
                <option value="SUBJECT">仅当前岗位</option>
                <option value="JOB_SEARCH">当前求职周期，先生成修改提案</option>
                <option value="LONG_TERM">长期偏好，先生成修改提案</option>
              </select>
            </label>
          )}
          <button
            className="solid"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await respond(pending.card, pending.option, true, reason);
                setPending(null);
              })
            }
          >
            {pending.option.requiresConfirmation ? '确认' : '记录判断'}
          </button>
        </Modal>
      )}
      {modal === 'profile' && state && (
        <Modal title="职业资料与目标" onClose={() => setModal(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act(async () => {
                await client.command('profile/import', { text: String(f.get('text')) });
                setModal(undefined);
              });
            }}
          >
            <label>
              简历或经历文本
              <textarea
                name="text"
                defaultValue={state.profile.text}
                rows={9}
                required
                placeholder="粘贴简历、项目经历与技能。"
              />
            </label>
            {window.paochi && (
              <button
                type="button"
                className="text-link"
                onClick={async () => {
                  const file = await window.paochi!.selectFile();
                  if (file) {
                    const area = document.querySelector<HTMLTextAreaElement>('textarea[name=text]');
                    if (area) area.value = file.text;
                  }
                }}
              >
                选择本地文本文件
              </button>
            )}
            <button className="solid" disabled={busy}>
              保存资料并交给 Agent 整理
            </button>
          </form>
          <hr />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const target = String(f.get('target')).trim(),
                cities = String(f.get('cities')).trim(),
                exclude = String(f.get('exclude')).trim();
              const entries = [
                ...state.profile.entries.filter(
                  (e) => !['target', 'cities', 'exclude'].includes(e.key),
                ),
                ...(
                  [
                    { key: 'target', value: target, kind: 'goal' },
                    { key: 'cities', value: cities, kind: 'soft_preference' },
                    { key: 'exclude', value: exclude, kind: 'hard_constraint' },
                  ] as const
                )
                  .filter((e) => e.value)
                  .map((e) => ({
                    ...e,
                    confirmed: true,
                    scope: 'JOB_SEARCH',
                    evidenceIds: [],
                    strength: 0,
                    confidence: 'confirmed',
                  })),
              ];
              void act(() => client.command('profile/confirm', { entries }, state.profile.version));
            }}
          >
            <label>
              目标方向
              <input
                name="target"
                defaultValue={state.profile.entries.find((e) => e.key === 'target')?.value}
              />
            </label>
            <label>
              优先城市
              <input
                name="cities"
                defaultValue={state.profile.entries.find((e) => e.key === 'cities')?.value}
              />
            </label>
            <label>
              排除的岗位标题关键词（逗号分隔）
              <input
                name="exclude"
                defaultValue={state.profile.entries.find((e) => e.key === 'exclude')?.value}
              />
            </label>
            <button className="outline" disabled={busy}>
              确认这些条件
            </button>
          </form>
          {state.proposals
            .filter((p) => p.status === 'CONFIRMED')
            .slice(-1)
            .map((p) => (
              <button
                key={p.id}
                className="text-link"
                onClick={() =>
                  void act(() => client.command(`profile/proposals/${p.id}/undo`, {}, p.version))
                }
              >
                撤销最近一次画像修改
              </button>
            ))}
        </Modal>
      )}
      {modal === 'job' && (
        <Modal title="放入一个真实机会" onClose={() => setModal(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act(async () => {
                await client.command('jobs/import', {
                  title: String(f.get('title')),
                  company: String(f.get('company')),
                  text: String(f.get('text')),
                  url: String(f.get('url')) || undefined,
                  location: String(f.get('location')) || undefined,
                });
                setModal(undefined);
              });
            }}
          >
            <label>
              岗位名称
              <input name="title" required />
            </label>
            <label>
              公司
              <input name="company" />
            </label>
            <label>
              地点（可留空）
              <input name="location" />
            </label>
            <label>
              申请链接
              <input name="url" type="url" />
            </label>
            <label>
              岗位描述
              <textarea name="text" rows={8} required />
            </label>
            <button className="solid" disabled={busy}>
              保存并判断机会
            </button>
          </form>
        </Modal>
      )}
      {modal === 'artifact' && artifact && (
        <Modal title="检查申请材料" onClose={() => setModal(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act(async () => {
                await client.command(
                  `artifacts/${artifact.id}/edit`,
                  {
                    text: String(f.get('text')),
                    missing: String(f.get('missing'))
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  },
                  artifact.version,
                );
                setModal(undefined);
              });
            }}
          >
            <label>
              材料正文
              <textarea name="text" rows={12} defaultValue={artifact.text} />
            </label>
            <label>
              仍待补充的事项，每行一项
              <textarea name="missing" defaultValue={artifact.missing.join('\n')} />
            </label>
            <p>已在正文补充完整后，可从缺失清单中移除对应项。</p>
            <button className="solid" disabled={busy}>
              保存修改
            </button>
          </form>
        </Modal>
      )}
      {modal === 'progress' && application && (
        <Modal title="记录申请进展" onClose={() => setModal(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act(async () => {
                await client.command(
                  `applications/${application.id}/follow-up`,
                  { status: String(f.get('status')), evidence: String(f.get('evidence')) },
                  application.version,
                );
                setModal(undefined);
              });
            }}
          >
            <label>
              进展
              <select name="status">
                {['TEST', 'INTERVIEW', 'REJECTED', 'WITHDRAWN', 'APPLIED'].map((x) => (
                  <option key={x} value={x}>
                    {pretty(x)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              本人确认或通知原文
              <textarea name="evidence" required />
            </label>
            <button className="solid" disabled={busy}>
              确认记录
            </button>
          </form>
        </Modal>
      )}
      {modal === 'offer' && application && (
        <Modal title="录入正式 Offer" onClose={() => setModal(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const k = (name: string) => {
                const v = String(f.get(name) ?? '').trim();
                return v
                  ? {
                      status: 'known' as const,
                      value: name === 'deadline' ? new Date(v).toISOString() : v,
                    }
                  : unknown;
              };
              void act(async () => {
                await client.command(
                  `applications/${application.id}/offers`,
                  {
                    title: String(f.get('title')),
                    conditions: {
                      location: k('location'),
                      salary: k('salary'),
                      salaryAmount: f.get('salaryAmount')
                        ? { status: 'known', value: Number(f.get('salaryAmount')) }
                        : unknown,
                      currency: k('currency'),
                      period: k('period'),
                      workMode: k('workMode'),
                      startDate: k('startDate'),
                      deadline: k('deadline'),
                    },
                    evidence: String(f.get('evidence')),
                  },
                  application.version,
                );
                setModal(undefined);
              });
            }}
          >
            <label>
              Offer 名称
              <input name="title" required defaultValue={job?.title} />
            </label>
            <div className="form-grid">
              {[
                ['location', '地点'],
                ['salary', '薪资'],
                ['currency', '币种'],
                ['period', '薪资周期'],
                ['workMode', '工作形式'],
                ['startDate', '入职时间'],
              ].map(([name, label]) => (
                <label key={name}>
                  {label}
                  <input name={name} />
                </label>
              ))}
            </div>
            <label>
              答复截止时间
              <input name="deadline" type="datetime-local" />
            </label>
            <label>
              明确的薪资金额（可留空）
              <input
                name="salaryAmount"
                type="number"
                min={0}
                step="any"
                placeholder="只填写已确认的金额"
              />
            </label>
            <label>
              录用通知原文／本人确认
              <textarea name="evidence" required />
            </label>
            <button className="solid" disabled={busy}>
              保存并梳理条件
            </button>
          </form>
        </Modal>
      )}
      {modal === 'inbox' && state && (
        <Modal title="待处理与提醒" onClose={() => setModal(undefined)}>
          {state.notifications
            .slice()
            .reverse()
            .map((n) => (
              <button
                key={n.id}
                className="inbox-row"
                onClick={() => {
                  select(n.subject);
                  setModal(undefined);
                  void act(() => client.command(`notifications/${n.id}/read`));
                }}
              >
                <Bell size={16} />
                <span>
                  {n.title}
                  <small>{n.handledAt ? '已处理' : n.seenAt ? '已查看' : '待查看'}</small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
        </Modal>
      )}
      {modal === 'settings' && state && (
        <Modal title="个人实例设置" onClose={() => setModal(undefined)}>
          <h3>模型连接</h3>
          <p>
            {state.modelError ??
              (state.modelReady
                ? '模型连接验证成功。填写新信息可以更换模型。'
                : '先验证模型连接，成功后保存并处理排队事项。')}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              void act(async () => {
                await client.request('system/model', {
                  key: String(f.get('key')),
                  model: String(f.get('model')),
                  baseUrl: String(f.get('baseUrl')),
                });
                form.reset();
              });
            }}
          >
            <label>
              API 地址
              <input name="baseUrl" type="url" defaultValue="https://api.openai.com/v1" required />
            </label>
            <label>
              模型名称
              <input name="model" placeholder="供应商提供的模型 ID" required />
            </label>
            <label>
              API Key
              <input name="key" type="password" autoComplete="off" required />
            </label>
            <p className="muted">连接信息保存在个人服务的数据目录，密钥不会返回到页面。</p>
            <button className="solid" disabled={busy}>
              {busy ? '正在验证连接…' : '验证并保存模型连接'}
            </button>
          </form>
          <h3>设备连接</h3>
          <p>手机访问这台主机的局域网地址，再输入配对码。</p>
          <button
            className="outline"
            onClick={() =>
              void act(async () => {
                const p = await client.request<{ code: string }>('devices/pair-code', {});
                setPairCode(p.code);
              })
            }
          >
            <Link2 size={16} />
            生成配对码
          </button>
          {pairCode && (
            <div className="pair-code">
              {pairCode}
              <small>5 分钟内有效</small>
            </div>
          )}
          <h3>通知策略</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act(() =>
                client.command(
                  'notifications/policy',
                  {
                    timezone: String(f.get('timezone')),
                    quietStart: Number(f.get('quietStart')),
                    quietEnd: Number(f.get('quietEnd')),
                    opportunityLimit: Number(f.get('opportunityLimit')),
                    clarificationLimit: 1,
                    paused: f.get('paused') === 'on',
                  },
                  state.policy.version,
                ),
              );
            }}
          >
            <label>
              时区
              <input name="timezone" defaultValue={state.policy.timezone} />
            </label>
            <div className="form-grid">
              <label>
                免打扰开始（小时）
                <input
                  name="quietStart"
                  type="number"
                  min={0}
                  max={23}
                  defaultValue={state.policy.quietStart}
                />
              </label>
              <label>
                免打扰结束
                <input
                  name="quietEnd"
                  type="number"
                  min={0}
                  max={23}
                  defaultValue={state.policy.quietEnd}
                />
              </label>
            </div>
            <label>
              每天机会提醒上限
              <input
                name="opportunityLimit"
                type="number"
                min={0}
                max={20}
                defaultValue={state.policy.opportunityLimit}
              />
            </label>
            <label className="checkbox">
              <input name="paused" type="checkbox" defaultChecked={state.policy.paused} />
              暂停主动通知
            </label>
            <button className="solid" disabled={busy}>
              保存通知设置
            </button>
          </form>
          <h3>后台工作</h3>
          {state.triggers.map((r) => (
            <label className="checkbox" key={r.id}>
              <input
                type="checkbox"
                checked={r.enabled}
                onChange={(e) =>
                  void act(() =>
                    client.command(
                      `triggers/${r.id}/update`,
                      { enabled: e.target.checked, intervalMs: r.intervalMs },
                      r.version,
                    ),
                  )
                }
              />
              {r.kind === 'SOURCE' ? '定时检查公开岗位' : '检查 Offer 截止时间'}
            </label>
          ))}
          <button
            className="outline"
            onClick={() =>
              void act(async () => {
                const result = await client.request<{ path: string }>('system/backup', {});
                alert(`备份已保存：${result.path}`);
              })
            }
          >
            创建一致性备份
          </button>
          <details>
            <summary>执行记录与用量</summary>
            <p>已记录 {state.usage.length} 次模型调用</p>
            {state.workItems
              .slice(-10)
              .reverse()
              .map((w) => (
                <p key={w.id}>
                  {pretty(w.status)} · {w.reason}
                  {w.error && ` · ${w.error}`}
                  {w.status === 'FAILED' && (
                    <button
                      className="outline"
                      disabled={busy}
                      onClick={() =>
                        void act(() => client.command(`work-items/${w.id}/retry`, {}, w.version))
                      }
                    >
                      重试
                    </button>
                  )}
                </p>
              ))}
          </details>
        </Modal>
      )}
    </div>
  );
}
