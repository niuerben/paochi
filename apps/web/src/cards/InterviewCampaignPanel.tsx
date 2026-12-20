import { useState } from 'react';
import { LayoutGrid, Sparkles } from 'lucide-react';
import type { InterviewCampaign, InterviewMastery, InterviewRound } from '@paochi/contracts';
import {
  mistySkyTokens,
  MISTY_SKY_SUCCESS_BG,
  MISTY_SKY_SUCCESS_TEXT,
  MISTY_SKY_TEXT_MUTED,
  MISTY_SKY_TEXT_SECONDARY,
} from '../theme/misty-sky.ts';

export const ROUND_META: { key: InterviewRound; label: string; shortLabel: string }[] = [
  { key: 'written', label: '笔试', shortLabel: '笔试' },
  { key: 'round1', label: '一面', shortLabel: '一面' },
  { key: 'round2', label: '二面', shortLabel: '二面' },
  { key: 'hr', label: 'HR 面', shortLabel: 'HR 面' },
];

export const MASTERY_META: Record<
  InterviewMastery,
  { label: string; bg: string; color: string; border: string; next: InterviewMastery }
> = {
  unprepared: {
    label: '未准备',
    bg: '#F1F5F9',
    color: MISTY_SKY_TEXT_SECONDARY,
    border: '#E2E8F0',
    next: 'fuzzy',
  },
  fuzzy: {
    label: '模糊',
    bg: '#FEF9C3',
    color: '#A16207',
    border: '#FDE68A',
    next: 'mastered',
  },
  mastered: {
    label: '已掌握',
    bg: MISTY_SKY_SUCCESS_BG,
    color: MISTY_SKY_SUCCESS_TEXT,
    border: '#BBF7D0',
    next: 'unprepared',
  },
};

function getHeatCellStyle(count: number) {
  if (count <= 0) {
    return { backgroundColor: '#F8FAFC', color: '#94A3B8', fontWeight: 500 };
  }
  if (count <= 2) {
    return { backgroundColor: '#EBF3FC', color: '#475569', fontWeight: 500 };
  }
  if (count <= 5) {
    return { backgroundColor: '#BFDBFE', color: '#1E3A5F', fontWeight: 600 };
  }
  if (count <= 7) {
    return { backgroundColor: '#7DA2D1', color: '#FFFFFF', fontWeight: 600 };
  }
  return { backgroundColor: '#5076AA', color: '#FFFFFF', fontWeight: 600 };
}

interface InterviewCampaignPanelProps {
  company: string;
  jobTitle: string;
  campaign: InterviewCampaign | null;
  loading?: boolean;
  onFetchCampaign: () => void;
  onUpdateMastery: (questionId: string, next: InterviewMastery) => void;
  diagnostics?: InterviewFetchDiagnostics;
}

export type InterviewFetchDiagnostics = {
  fetchedOnce: boolean;
  sourceStats: Record<string, { fetched: number; accepted?: number; error?: string }>;
  error?: string;
};

export function InterviewCampaignPanel({
  company,
  jobTitle,
  campaign,
  loading = false,
  onFetchCampaign,
  onUpdateMastery,
  diagnostics,
}: InterviewCampaignPanelProps) {
  const [selectedRound, setSelectedRound] = useState<InterviewRound | 'all'>('all');
  const [heatmapOpen, setHeatmapOpen] = useState(false);

  if (!campaign || campaign.questions.length === 0) {
    return (
      <div
        style={{
          marginTop: '20px',
          padding: '32px 28px 36px 28px',
          borderRadius: '16px',
          border: `1px solid ${mistySkyTokens.dividerColor}`,
          backgroundColor: '#FFFFFF',
          boxShadow: '0 6px 24px rgba(51, 65, 85, 0.04)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: '16px',
        }}
      >
        <div
          style={{
            width: '100%',
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: '10px',
            marginBottom: '6px',
          }}
        >
          {ROUND_META.map((round) => (
            <div
              key={round.key}
              style={{
                padding: '14px 10px',
                borderRadius: '12px',
                border: `1px dashed ${mistySkyTokens.dividerColor}`,
                backgroundColor: '#F8FAFC',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              <span style={{ fontSize: '13px', fontWeight: 600, color: '#64748B' }}>{round.label}</span>
              <span style={{ fontSize: '11px', color: '#94A3B8' }}>
                {loading ? '正在检索...' : '待填充 ? 题'}
              </span>
            </div>
          ))}
        </div>

        <span
          style={{
            width: '44px',
            height: '44px',
            borderRadius: '14px',
            backgroundColor: mistySkyTokens.pillBg,
            color: mistySkyTokens.accentColor,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Sparkles size={20} />
        </span>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ fontSize: '16px', fontWeight: 600, color: mistySkyTokens.textPrimary }}>
            {diagnostics?.error ? `检索失败「${company} · ${jobTitle}」` : diagnostics?.fetchedOnce ? `已完成检索，但暂无可用真题` : `尚未加载「${company} · ${jobTitle}」面经与笔试情报`}
          </div>
          <div style={{ fontSize: '12px', color: MISTY_SKY_TEXT_MUTED, lineHeight: 1.6 }}>
            {diagnostics?.error ?? (diagnostics?.fetchedOnce ? '公开来源已检索，当前没有通过公司与岗位门禁并能抽出题目的内容。' : '点击下方按钮触发 Agent 自动检索面经来源，提取面试流程、笔试形式与高频真题。')}
          </div>
          {diagnostics?.fetchedOnce && Object.keys(diagnostics.sourceStats).length > 0 && (
            <div style={{ width: '100%', fontSize: '11px', color: MISTY_SKY_TEXT_MUTED, lineHeight: 1.7 }}>
              {Object.entries(diagnostics.sourceStats).map(([source, stat]) => <div key={source}>{source}：{stat.fetched} 候选 / {stat.accepted ?? 0} 条通过{stat.error ? ` · ${stat.error}` : ''}</div>)}
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={onFetchCampaign}
          style={{
            marginTop: '4px',
            height: '38px',
            padding: '0 22px',
            borderRadius: '10px',
            border: 'none',
            backgroundColor: mistySkyTokens.accentColor,
            color: '#FFFFFF',
            fontSize: '13px',
            fontWeight: 500,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '7px',
            cursor: loading ? 'wait' : 'pointer',
            boxShadow: '0 4px 14px rgba(91, 130, 184, 0.25)',
          }}
        >
          <Sparkles size={14} />
          <span>{loading ? '正在检索面经...' : diagnostics?.fetchedOnce ? '重新检索' : '查看面经'}</span>
        </button>
      </div>
    );
  }

  const countByRound = (round: InterviewRound) =>
    campaign.questions.filter((q) => q.round === round).length;

  const visibleQuestions =
    selectedRound === 'all'
      ? campaign.questions
      : campaign.questions.filter((q) => q.round === selectedRound);

  return (
    <div style={{ marginTop: '20px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '15px', fontWeight: 600, color: mistySkyTokens.textPrimary }}>
            {campaign.company} · 战役概览
          </span>
          <span
            style={{
              fontSize: '11px',
              fontWeight: 600,
              padding: '3px 9px',
              borderRadius: '9999px',
              backgroundColor: MISTY_SKY_SUCCESS_BG,
              color: MISTY_SKY_SUCCESS_TEXT,
            }}
          >
            已同步 {campaign.questions.length} 道真题
          </span>
        </div>

        <button
          type="button"
          onClick={() => setHeatmapOpen((prev) => !prev)}
          style={{
            height: '32px',
            padding: '0 12px',
            borderRadius: '9px',
            border: `1px solid ${heatmapOpen ? mistySkyTokens.accentColor : mistySkyTokens.dividerColor}`,
            backgroundColor: heatmapOpen ? mistySkyTokens.pillBg : '#FFFFFF',
            color: heatmapOpen ? mistySkyTokens.accentColor : mistySkyTokens.textPrimary,
            fontSize: '12px',
            fontWeight: 500,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            cursor: 'pointer',
          }}
        >
          <LayoutGrid size={13} />
          <span>{heatmapOpen ? '收起热力分布' : '展开热力分布'}</span>
        </button>
      </div>

      {heatmapOpen && campaign.heatmap.length > 0 && (
        <div
          style={{
            padding: '18px 20px',
            borderRadius: '14px',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            backgroundColor: '#FFFFFF',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          <div>
            <div style={{ fontSize: '14px', fontWeight: 600, color: mistySkyTokens.textPrimary }}>
              高频考点 × 轮次热力矩阵
            </div>
            <div style={{ fontSize: '11px', color: MISTY_SKY_TEXT_MUTED, marginTop: '3px' }}>
              颜色越深代表近半年面经中出现频次越高
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(180px, 1.8fr) repeat(4, minmax(64px, 1fr))',
              gap: '8px',
              alignItems: 'center',
            }}
          >
            <div style={{ fontSize: '12px', color: MISTY_SKY_TEXT_MUTED, fontWeight: 500 }}>考点维度</div>
            {ROUND_META.map((round) => (
              <div
                key={round.key}
                style={{
                  fontSize: '12px',
                  fontWeight: 600,
                  color: mistySkyTokens.textPrimary,
                  textAlign: 'center',
                }}
              >
                {round.label}
              </div>
            ))}

            {campaign.heatmap.map((row) => (
              <div key={row.topic} style={{ display: 'contents' }}>
                <div
                  style={{
                    fontSize: '12px',
                    fontWeight: 600,
                    color: mistySkyTokens.textPrimary,
                    paddingRight: '8px',
                  }}
                >
                  {row.topic}
                </div>
                {ROUND_META.map((round) => {
                  const count = row.counts[round.key] ?? 0;
                  const cellStyle = getHeatCellStyle(count);
                  const isActiveRound = selectedRound === round.key;
                  return (
                    <button
                      key={round.key}
                      type="button"
                      disabled={count === 0}
                      onClick={() =>
                        setSelectedRound((prev) => (prev === round.key ? 'all' : round.key))
                      }
                      style={{
                        height: '38px',
                        borderRadius: '10px',
                        border: isActiveRound
                          ? `1.5px solid ${mistySkyTokens.accentColor}`
                          : '1px solid transparent',
                        fontSize: '12px',
                        cursor: count > 0 ? 'pointer' : 'default',
                        ...cellStyle,
                      }}
                    >
                      {count} 次
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      <div
        style={{
          padding: '16px 18px',
          borderRadius: '14px',
          border: `1px solid ${mistySkyTokens.dividerColor}`,
          backgroundColor: '#F8FAFC',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: '12px', fontWeight: 600, color: MISTY_SKY_TEXT_SECONDARY }}>
            面试流程轴（点击任意节点直接筛选下方题目）
          </span>
          {selectedRound !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedRound('all')}
              style={{
                border: 'none',
                background: 'transparent',
                fontSize: '11px',
                color: mistySkyTokens.accentColor,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              显示全部轮次
            </button>
          )}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            gap: '10px',
          }}
        >
          {ROUND_META.map((round) => {
            const count = countByRound(round.key);
            const active = selectedRound === round.key;
            const hint = campaign.roundHints[round.key];
            return (
              <button
                key={round.key}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedRound((prev) => (prev === round.key ? 'all' : round.key))}
                style={{
                  textAlign: 'left',
                  padding: '12px 12px',
                  borderRadius: '11px',
                  border: active
                    ? `1.5px solid ${mistySkyTokens.accentColor}`
                    : `1px solid ${mistySkyTokens.dividerColor}`,
                  backgroundColor: active ? '#F5F9FF' : '#FFFFFF',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  transition: 'all 140ms ease',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: mistySkyTokens.textPrimary }}>
                    {round.label}
                  </span>
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      padding: '1px 7px',
                      borderRadius: '9999px',
                      backgroundColor: count > 0 ? mistySkyTokens.pillBg : '#F1F5F9',
                      color: count > 0 ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_MUTED,
                    }}
                  >
                    {count} 题
                  </span>
                </div>
                <span
                  style={{
                    fontSize: '11px',
                    color: MISTY_SKY_TEXT_MUTED,
                    lineHeight: 1.4,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {hint || '高频考点汇总'}
                </span>
              </button>
            );
          })}
        </div>

        {(campaign.writtenTestSummary || campaign.writtenTestPassHint) && (
          <div
            style={{
              paddingTop: '10px',
              borderTop: `1px solid ${mistySkyTokens.dividerColor}`,
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              fontSize: '12px',
              lineHeight: 1.55,
            }}
          >
            {campaign.writtenTestSummary && (
              <div style={{ color: mistySkyTokens.textPrimary }}>
                <strong style={{ fontWeight: 600 }}>笔试形式：</strong>
                {campaign.writtenTestSummary}
              </div>
            )}
            {campaign.writtenTestPassHint && (
              <div style={{ color: mistySkyTokens.accentColor, fontWeight: 500 }}>
                {campaign.writtenTestPassHint}
              </div>
            )}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {visibleQuestions.length === 0 ? (
          <div
            style={{
              padding: '28px 16px',
              borderRadius: '12px',
              border: `1px dashed ${mistySkyTokens.dividerColor}`,
              textAlign: 'center',
              fontSize: '12px',
              color: MISTY_SKY_TEXT_MUTED,
            }}
          >
            当前轮次暂无真题
          </div>
        ) : (
          visibleQuestions.map((item) => {
            const roundLabel = ROUND_META.find((r) => r.key === item.round)?.label ?? item.round;
            const masteryMeta = MASTERY_META[item.mastery];
            return (
              <article
                key={item.id}
                style={{
                  padding: '16px 18px',
                  borderRadius: '14px',
                  border: `1px solid ${mistySkyTokens.dividerColor}`,
                  backgroundColor: '#FFFFFF',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 600,
                        padding: '2px 8px',
                        borderRadius: '6px',
                        backgroundColor: mistySkyTokens.pillBg,
                        color: mistySkyTokens.accentColor,
                      }}
                    >
                      {roundLabel} · {item.category}
                    </span>
                    <span style={{ fontSize: '11px', color: MISTY_SKY_TEXT_MUTED }}>
                      {item.frequency} 贴提及
                      {item.sources.length > 0 ? ` · ${item.sources.join(' / ')}` : ''}
                    </span>
                    {item.provenance === 'curated' && <span style={{ fontSize: '10px', padding: '2px 6px', borderRadius: '5px', backgroundColor: '#FFF7ED', color: '#C2410C' }}>整理题库</span>}
                  </div>

                  <button
                    type="button"
                    aria-label={`切换掌握状态：${masteryMeta.label}`}
                    onClick={() => onUpdateMastery(item.id, masteryMeta.next)}
                    style={{
                      padding: '2px 10px',
                      borderRadius: '9999px',
                      border: `1px solid ${masteryMeta.border}`,
                      backgroundColor: masteryMeta.bg,
                      color: masteryMeta.color,
                      fontSize: '11px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {masteryMeta.label}
                  </button>
                </div>

                <div style={{ fontSize: '14px', fontWeight: 600, color: mistySkyTokens.textPrimary, lineHeight: 1.55 }}>
                  {item.question}
                </div>

                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: '10px',
                    backgroundColor: '#F8FAFC',
                    color: MISTY_SKY_TEXT_SECONDARY,
                    fontSize: '12.5px',
                    lineHeight: 1.7,
                    whiteSpace: 'pre-line',
                  }}
                >
                  {item.answerOutline}
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
