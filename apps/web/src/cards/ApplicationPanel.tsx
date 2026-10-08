import { useState, useEffect, useRef } from 'react';
import type { PaochiClient, State } from '../../../../packages/sdk/src/index.js';
import type { Task } from '../../../../packages/contracts/src/domain/career.js';
import { Modal } from '../../../../packages/ui/src/index.js';

export function ApplicationPanel({
  client,
  state,
  task,
  busy,
  act,
  verificationBusy,
  submitVerification,
}: {
  client: PaochiClient;
  state: State;
  task: Task;
  busy: boolean;
  act: (fn: () => Promise<unknown>) => Promise<void>;
  verificationBusy: { current: boolean; sending?: boolean;
    pending?: ReturnType<PaochiClient['verifyBrowserSubmission']> };
  submitVerification?: (code: string) => Promise<void>;
}) {
  const material = state.applicationV2?.materials.find((a) => a.taskId === task.id);
  const review = state.applicationV2?.reviews.filter((r) => r.binding.taskId === task.id).at(-1);
  const card = state.applicationV2?.cards.find(
    (c) => c.subject.id === task.id && c.status === 'OPEN',
  );
  const result = state.applicationV2?.results.filter((r) => r.binding.taskId === task.id).at(-1);
  const revalidation = state.applicationV2?.revalidations
    .filter((r) =>
      state.applicationV2?.reviews.some((v) => v.id === r.reviewId && v.binding.taskId === task.id),
    )
    .at(-1);
  const validity = state.applicationV2?.reviewValidity.find((v) => v.reviewId === review?.id);
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [value, setValue] = useState('');
  const [code, setCode] = useState('');
  const [verificationError, setVerificationError] = useState('');
  const [taskActionMessage, setTaskActionMessage] = useState('');
  const [fieldFilter, setFieldFilter] = useState<'ALL' | 'MISSING' | 'DRAFT' | 'CONFIRMED'>('ALL');
  const actRef = useRef(act);
  actRef.current = act;
  const manual = state.applicationV2?.manualSubmissions?.find(r => r.binding.taskId === task.id);
  const challengeId = result?.status === 'WAITING_VERIFICATION' ? result.challengeId : undefined;
  useEffect(() => {
    setCode('');
    setVerificationError('');
    if (!challengeId || ['COMPLETED', 'CANCELLED', 'FAILED'].includes(task.status)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!active) return;
      if (verificationBusy.current || verificationBusy.sending) { timer = setTimeout(poll, 5000); return; }
      verificationBusy.current = true;
      let again = true;
      try {
        const pending = client.verifyBrowserSubmission(task.id);
        verificationBusy.pending = pending;
        const checked = await pending;
        again = checked.status === 'WAITING_VERIFICATION';
        if (active && !verificationBusy.sending && (checked.status !== 'WAITING_VERIFICATION' || checked.challengeId !== challengeId))
          await actRef.current(async () => checked);
      } catch {
        again = false;
        if (active) setVerificationError('核实中断，请检查浏览器会话并手动核实');
      } finally { verificationBusy.current = false; verificationBusy.pending = undefined; }
      if (active && again) timer = setTimeout(poll, 5000);
    };
    timer = setTimeout(poll, 5000);
    // Let an already-running read finish: aborting the browser port closes its
    // session. Leaving the panel stops future polls and ignores this read.
    return () => { active = false; clearTimeout(timer); };
  }, [challengeId, task.id, task.status, client]);
  if (!material) return null;
  const ended = ['COMPLETED', 'CANCELLED', 'FAILED'].includes(task.status);
  const editingField = material.formFields.find((f) => f.id === editing);
  const taskWork = state.workItems.filter((w) => w.subject.kind === 'task' && w.subject.id === task.id)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).at(-1);
  async function download(format: 'TXT' | 'PDF') {
    const file = await client.exportResume(
      material!.id,
      material!.version,
      material!.resumeVersion,
      format,
    );
    const blob = await client.downloadFile(file.fileId);
    const url = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.fileName;
      anchor.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  return (
    <section className="artifact-panel application-materials">
      <h3>本次申请材料</h3>
      <section className="resume-card">
      <div className="material-section-heading">
        <h4>申请简历</h4>
        <span className={`field-status ${material.resumeStatus.toLowerCase()}`}>
          {material.resumeText ? material.resumeStatus === 'CONFIRMED' ? '已确认' : '待检查' : '尚未生成'}
        </span>
      </div>
      {material.resumeText ? (
        <details className="resume-preview">
          <summary>查看简历正文</summary>
          <p className="prewrap">{material.resumeText}</p>
        </details>
      ) : <p className="material-empty">简历正文还没有整理好。</p>}
      {material.resumeMissing.map((m) => (
        <p className="missing" key={m.id}>
          {m.prompt}
        </p>
      ))}
      <div className="material-actions">
        <button
          className="outline"
          disabled={busy || ended}
          onClick={() => {
            setEditing('resume');
            setValue(material.resumeText);
          }}
        >
          编辑简历
        </button>
        {(['TXT', 'PDF'] as const).map((format) => (
          <button
            className="text-link"
            key={format}
            disabled={busy || !material.resumeText || ended}
            onClick={() => void act(() => download(format))}
          >
            下载 {format}
          </button>
        ))}
        <button
          className="solid"
          disabled={busy || ended || !material.resumeText}
          onClick={() =>
            void act(() =>
              client.command(
                `artifacts/${material.id}/confirm`,
                {
                  target: { kind: 'RESUME', resumeVersion: material.resumeVersion },
                  confirmed: true,
                },
                material.version,
              ),
            )
          }
        >
          确认简历
        </button>
      </div>
      </section>
      <div className="material-section-heading form-section-heading">
      <div>
        <h4>申请表填写</h4>
        <p>检查已有答案，补齐缺少的信息。</p>
      </div>
      <button
        className="outline"
        disabled={busy || ended}
        onClick={() => {
          setEditing('questions');
          setValue('');
        }}
      >
        添加表单问题
      </button>
      </div>
      {state.applicationV2?.proposals
        .filter((p) => p.taskId === task.id && p.status === 'OPEN')
        .map((p) => (
          <section className="field-proposal" key={p.id}>
            <h4>发现 {p.fields.length} 个待添加的问题</h4>
            <ul>{p.fields.map((f) => (
              <li key={f.id}>
                {f.label}
                {f.required ? '（必填）' : '（选填）'}
              </li>
            ))}</ul>
            <div className="material-actions">
            <button
              className="solid"
              disabled={busy}
              onClick={() =>
                void act(() =>
                  client.command(
                    `material-field-proposals/${p.id}/respond`,
                    { confirmed: true },
                    p.version,
                  ),
                )
              }
            >
              添加这些问题
            </button>
            <button
              className="outline"
              disabled={busy}
              onClick={() =>
                void act(() =>
                  client.command(
                    `material-field-proposals/${p.id}/respond`,
                    { confirmed: false },
                    p.version,
                  ),
                )
              }
            >
              暂不添加
            </button>
            </div>
          </section>
        ))}
      {!!material.formFields.length && (
        <div className="field-filters" role="group" aria-label="筛选填写进度">
          {([
            ['ALL', '全部'], ['MISSING', '待补充'], ['DRAFT', '待确认'], ['CONFIRMED', '已确认'],
          ] as const).map(([filter, label]) => (
            <button key={filter} aria-pressed={fieldFilter === filter}
              onClick={() => setFieldFilter(filter)}>
              {label}<span>{material.formFields.filter((f) => filter === 'ALL' || f.status === filter).length}</span>
            </button>
          ))}
        </div>
      )}
      {!material.formFields.length && <p className="material-empty">还没有表单问题。添加申请页面上的问题后，在这里检查和补充答案。</p>}
      {!!material.formFields.length && !material.formFields.some((f) => fieldFilter === 'ALL' || f.status === fieldFilter) &&
        <p className="material-empty">这一类暂时没有需要处理的内容。</p>}
      <div className="form-field-grid">
      {material.formFields.filter((f) => fieldFilter === 'ALL' || f.status === fieldFilter).map((f) => (
        <section className={`form-field-card ${f.status.toLowerCase()}`} key={f.id}>
          <div className="field-card-heading">
            <h5>{f.label}<span className="field-required">{f.required ? '必填' : '选填'}</span></h5>
            <span className={`field-status ${f.status.toLowerCase()}`}>
              {f.status === 'CONFIRMED' ? '已确认' : f.status === 'MISSING' ? '待补充' : '待确认'}
            </span>
          </div>
          {f.type === 'CHOICE' && f.choices.length ? (
            f.choices.length <= 6 ? (
              <div className="field-choice-options" role="group" aria-label={f.label}>
                {f.choices.map((choice) => (
                  <button key={choice} aria-pressed={f.answer === choice} disabled={busy || ended}
                    onClick={() => void act(() => client.editField(material.id, material.version, f.id, f.version, choice))}>
                    {choice}
                  </button>
                ))}
              </div>
            ) : (
              <label className="field-choice-select">
                <span>选择答案</span>
                <select aria-label={f.label} value={f.answer} disabled={busy || ended}
                  onChange={(e) => {
                    const answer = e.target.value;
                    void act(() => client.editField(material.id, material.version, f.id, f.version, answer));
                  }}>
                  <option value="">请选择</option>
                  {f.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
                </select>
              </label>
            )
          ) : <p className={`field-answer prewrap${f.answer ? '' : ' empty'}`}>{f.answer || '请补充这一项'}</p>}
          {!!f.missingReasons.length && <p className="field-hint">{f.missingReasons.join('；')}</p>}
          <div className="field-card-actions">
            {f.type !== 'CHOICE' || !f.choices.length ? <button
              className="outline"
              disabled={busy || ended}
              onClick={() => {
                setEditing(f.id);
                setValue(f.answer);
              }}
            >
              {f.answer ? '修改' : '补充'}
            </button> : <span className="field-choice-note">选择后保存为草稿</span>}
            {f.answer && <details className="field-more">
            <summary aria-label={`${f.label}的更多操作`}>更多</summary>
            <div className="field-more-actions">
            <button
              disabled={busy || !f.answer}
              onClick={() =>
                void act(async () => {
                  const copied = await client.copyField(material.id, f.id);
                  await navigator.clipboard.writeText(copied.text);
                })
              }
            >
              复制答案
            </button>
            <button
              disabled={busy || ended || !f.answer}
              onClick={() =>
                void act(() =>
                  client.command(
                    `artifacts/${material.id}/confirm`,
                    {
                      target: { kind: 'FORM_FIELD', fieldId: f.id, fieldVersion: f.version },
                      confirmed: true,
                    },
                    material.version,
                  ),
                )
              }
            >
              确认答案
            </button>
            </div>
            </details>}
          </div>
        </section>
      ))}
      </div>
      {review && (
        <section>
          <h4>网页实际审阅 · {review.status}</h4>
          <p>审阅有效至 {new Date(review.expiresAt).toLocaleString()}</p>
          {validity?.status === 'REVALIDATION_REQUIRED' && (
            <p>审阅已到期，继续核对时先做只读复验。</p>
          )}
          {revalidation && (
            <p>
              已复验续期 · 有效至 {new Date(revalidation.expiresAt).toLocaleString()} · 复验时间{' '}
              {new Date(revalidation.validatedAt).toLocaleString()}
            </p>
          )}
          {review.fields.map((f) => (
            <div key={f.fieldId}>
              <strong>
                {f.label} · {f.status}
              </strong>
              <p className="prewrap">
                拟填：{JSON.stringify(f.intendedValue)}
                <br />
                实际：{JSON.stringify(f.observedValue)}
              </p>
            </div>
          ))}
          {review.attachments.map((a) => (
            <p key={a.attachmentId}>
              附件：{a.observedFileName || '未上传'} · {a.status}
              {a.file ? ` · ${a.file.byteLength} 字节` : ''}
            </p>
          ))}
          {review.issues.map((issue, i) => (
            <p className="missing" key={i}>
              {issue}
            </p>
          ))}
        </section>
      )}
      {card && (
        <section className="decision-panel">
          <h3>{card.title}</h3>
          <p>{card.explanation}</p>
          <div className="choices">
            {card.options.map((o) => (
              <button
                className={o.requiresConfirmation ? 'solid' : 'outline'}
                key={o.id}
                disabled={busy || ended || Date.now() >= Date.parse(card.expiresAt)}
                onClick={() =>
                  o.requiresConfirmation
                    ? setConfirm(true)
                    : void act(() =>
                        client.command(
                          `interactions/${card.id}/respond`,
                          { optionId: o.id },
                          card.version,
                        ),
                      )
                }
              >
                {o.label}
              </button>
            ))}
          </div>
        </section>
      )}
      {result && (
        <p>
          {result.status === 'SUCCEEDED'
            ? '网站确认已提交'
            : result.status === 'FAILED'
              ? '网站明确拒绝'
              : result.status === 'WAITING_VERIFICATION' ? '等待邮箱验证码' : `结果待核实：${result.reason}`}
        </p>
      )}
      {manual && <p>网站确认已提交 · 浏览器人工提交核实</p>}
      {challengeId && !ended && (
        <section className="decision-panel">
          <h3>输入邮箱验证码</h3>
          <input aria-label="邮箱验证码" type="password" autoComplete="off" maxLength={128}
            value={code} onChange={e => setCode(e.target.value)} disabled={busy} />
          <button className="solid" disabled={busy || !code.trim() || !submitVerification} onClick={() => {
            const secret = code;
            setCode('');
            setVerificationError('');
            void submitVerification?.(secret);
          }}>验证并继续提交</button>
          {verificationError && <p className="missing">{verificationError}</p>}
        </section>
      )}
      {review && !ended && (
        <button className="outline" disabled={busy} onClick={() => {
          if (verificationBusy.current || verificationBusy.sending) return;
          verificationBusy.current = true;
          void act(async () => {
            try { return await client.verifyBrowserSubmission(task.id); }
            finally { verificationBusy.current = false; }
          });
        }}>我已在浏览器完成，核实结果</button>
      )}
      {!ended && card && Date.now() >= Date.parse(card.expiresAt) && <p className="field-hint">审阅已到期，先复验</p>}
      {!ended && taskWork && ['WAITING_INPUT', 'FAILED', 'QUEUED', 'RUNNING'].includes(taskWork.status) && (
        <div className="task-resume-actions">
        {taskWork.status === 'FAILED' && <p className="field-hint">
          {taskWork.error === 'VERSION_CONFLICT'
            ? '申请资料更新过，旧整理批次已失效；重试会按当前资料重新整理。'
            : '整理已中断，可以重试。'}
        </p>}
        {['QUEUED', 'RUNNING'].includes(taskWork.status) ? (
          <p role="status">{taskWork.status === 'QUEUED' ? '已排队，等待继续整理。' : '正在整理申请资料…'}</p>
        ) : <>
        <button
          className="outline"
          disabled={busy}
          onClick={() => {
            setTaskActionMessage('');
            void act(async () => {
              try {
                const output = taskWork.status === 'FAILED'
                  ? await client.command(`work-items/${taskWork.id}/retry`, {}, taskWork.version)
                  : await client.command(`tasks/${task.id}/resume-browser`, {}, task.version);
                setTaskActionMessage('已排队，等待继续整理。');
                return output;
              } catch (error) {
                setTaskActionMessage(error instanceof Error ? error.message : '未能继续，请重试。');
                throw error;
              }
            });
          }}
        >
          {taskWork.status === 'FAILED' ? '重试整理' : card && Date.now() >= Date.parse(card.expiresAt)
            ? '重新核对'
            : '继续核对'}
        </button>
        </>}
        {taskActionMessage && !['QUEUED', 'RUNNING'].includes(taskWork.status) && <p role="status">{taskActionMessage}</p>}
        </div>
      )}
      {confirm && card && (
        <Modal title="确认并授权提交本次申请" onClose={() => setConfirm(false)}>
          <p>按上方实际网页答案和附件提交一次。只有网站确认成功后才记为已投递。</p>
          <button
            className="solid"
            disabled={busy || Date.now() >= Date.parse(card.expiresAt)}
            onClick={() =>
              void act(async () => {
                await client.command(
                  `interactions/${card.id}/respond`,
                  { optionId: 'authorize_submission', confirmed: true },
                  card.version,
                );
                setConfirm(false);
              })
            }
          >
            确认并提交
          </button>
        </Modal>
      )}
      {editing && (
        <Modal
          title={
            editing === 'resume'
              ? '编辑简历正文'
              : editing === 'questions'
                ? '补充表单问题'
                : '编辑表单答案'
          }
          onClose={() => setEditing(undefined)}
        >
          <label>
            {editingField?.label ?? (editing === 'resume' ? '简历正文' : '粘贴申请页面上的问题')}
            {editingField?.type === 'CHOICE' ? (
              <select value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="">请选择</option>
                {editingField.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
              </select>
            ) : (
              <textarea rows={editingField ? 4 : 12} value={value} onChange={(e) => setValue(e.target.value)} />
            )}
          </label>
          {!!editingField?.missingReasons.length && <p>{editingField.missingReasons.join('；')}</p>}
          <button
            className="solid"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                if (editing === 'questions')
                  await client.command(
                    `tasks/${task.id}/form-questions`,
                    { text: value },
                    task.version,
                  );
                else if (editing === 'resume')
                  await client.editResume(
                    material.id,
                    material.version,
                    material.resumeVersion,
                    value,
                  );
                else {
                  const f = material.formFields.find((f) => f.id === editing)!;
                  await client.editField(material.id, material.version, f.id, f.version, value);
                }
                setEditing(undefined);
              })
            }
          >
            保存草稿
          </button>
        </Modal>
      )}
    </section>
  );
}
