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
}: {
  client: PaochiClient;
  state: State;
  task: Task;
  busy: boolean;
  act: (fn: () => Promise<unknown>) => Promise<void>;
  verificationBusy: { current: boolean; pending?: Promise<unknown> };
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
      if (verificationBusy.current) { timer = setTimeout(poll, 5000); return; }
      verificationBusy.current = true;
      let again = true;
      try {
        const pending = client.verifyBrowserSubmission(task.id);
        verificationBusy.pending = pending;
        const checked = await pending;
        again = checked.status === 'WAITING_VERIFICATION';
        if (active && (checked.status !== 'WAITING_VERIFICATION' || checked.challengeId !== challengeId))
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
    <section className="artifact-panel">
      <h3>本次申请材料</h3>
      <h4>简历 · {material.resumeStatus === 'CONFIRMED' ? '已确认' : '草稿'}</h4>
      <p className="prewrap">{material.resumeText || '等待整理简历正文'}</p>
      {material.resumeMissing.map((m) => (
        <p className="missing" key={m.id}>
          {m.prompt}
        </p>
      ))}
      <div className="choices">
        <button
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
            key={format}
            disabled={busy || !material.resumeText || ended}
            onClick={() => void act(() => download(format))}
          >
            下载 {format} · {material.resumeStatus === 'DRAFT' ? '未确认' : '已确认'}
          </button>
        ))}
        <button
          disabled={busy || ended}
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
      <h4>表单答案</h4>
      <button
        disabled={busy || ended}
        onClick={() => {
          setEditing('questions');
          setValue('');
        }}
      >
        补充表单问题
      </button>
      {state.applicationV2?.proposals
        .filter((p) => p.taskId === task.id && p.status === 'OPEN')
        .map((p) => (
          <section key={p.id}>
            <h4>补充字段提案</h4>
            {p.fields.map((f) => (
              <p key={f.id}>
                {f.label}
                {f.required ? '（必填）' : '（选填）'}
              </p>
            ))}
            <button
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
              确认补充字段
            </button>
            <button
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
              保留原字段
            </button>
          </section>
        ))}
      {material.formFields.map((f) => (
        <section key={f.id}>
          <strong>
            {f.label}
            {f.required ? '（必填）' : '（选填）'}
          </strong>
          <p className="prewrap">{f.answer || '尚未填写'}</p>
          <p>
            {f.status === 'CONFIRMED' ? '已确认' : f.status === 'MISSING' ? '待补充' : '草稿'}
            {f.missingReasons.length ? ` · ${f.missingReasons.join('；')}` : ''}
          </p>
          <div className="choices">
            <button
              disabled={busy || ended}
              onClick={() => {
                setEditing(f.id);
                setValue(f.answer);
              }}
            >
              编辑答案
            </button>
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
              确认此项
            </button>
          </div>
        </section>
      ))}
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
          <button disabled={busy || !code} onClick={() => {
            if (verificationBusy.current) return;
            const secret = code;
            setCode('');
            setVerificationError('');
            verificationBusy.current = true;
            void act(async () => {
              try { return await client.verification(task.id, challengeId, secret); }
              finally { verificationBusy.current = false; }
            });
          }}>验证并继续提交</button>
          {verificationError && <p className="missing">{verificationError}</p>}
        </section>
      )}
      {review && !ended && (
        <button disabled={busy} onClick={() => {
          if (verificationBusy.current) return;
          verificationBusy.current = true;
          void act(async () => {
            try { return await client.verifyBrowserSubmission(task.id); }
            finally { verificationBusy.current = false; }
          });
        }}>我已在浏览器完成，核实结果</button>
      )}
      {!ended && (
        <button
          disabled={busy}
          onClick={() =>
            void act(() => client.command(`tasks/${task.id}/resume-browser`, {}, task.version))
          }
        >
          {card && Date.now() >= Date.parse(card.expiresAt)
            ? '审阅已到期，先复验'
            : '已补充或接管完成，继续核对'}
        </button>
      )}
      {confirm && card && (
        <Modal title="确认并授权提交本次申请" onClose={() => setConfirm(false)}>
          <p>按上方实际网页答案和附件提交一次。只有网站确认成功后才记为已投递。</p>
          <button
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
          <textarea rows={12} value={value} onChange={(e) => setValue(e.target.value)} />
          <button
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
