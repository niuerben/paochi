import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { InterviewMastery, InterviewQuestion, InterviewRound } from '@paochi/contracts';
import { MASTERY_META, ROUND_META } from './InterviewCampaignPanel.tsx';
import { mistySkyTokens, MISTY_SKY_TEXT_MUTED, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

interface InterviewBankPanelProps {
  questions: InterviewQuestion[];
  bottomPaddingPx?: number;
  onUpdateMastery: (questionId: string, next: InterviewMastery) => void;
}

export function InterviewBankPanel({
  questions,
  bottomPaddingPx = 140,
  onUpdateMastery,
}: InterviewBankPanelProps) {
  const [query, setQuery] = useState('');
  const [companyFilter, setCompanyFilter] = useState('all');
  const [roundFilter, setRoundFilter] = useState<InterviewRound | 'all'>('all');
  const [masteryFilter, setMasteryFilter] = useState<InterviewMastery | 'all'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const companies = useMemo(
    () => Array.from(new Set(questions.map((q) => q.company))).sort((a, b) => a.localeCompare(b, 'zh-CN')),
    [questions],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return questions.filter((item) => {
      if (companyFilter !== 'all' && item.company !== companyFilter) return false;
      if (roundFilter !== 'all' && item.round !== roundFilter) return false;
      if (masteryFilter !== 'all' && item.mastery !== masteryFilter) return false;
      if (!q) return true;
      return (
        item.question.toLowerCase().includes(q) ||
        item.company.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.answerOutline.toLowerCase().includes(q)
      );
    });
  }, [questions, query, companyFilter, roundFilter, masteryFilter]);

  return (
    <div
      style={{
        height: '100%',
        overflowY: 'auto',
        backgroundColor: '#FFFFFF',
        padding: `20px 28px ${bottomPaddingPx}px 28px`,
      }}
    >
      <div style={{ maxWidth: '1160px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div
            style={{
              width: '240px',
              height: '34px',
              padding: '0 12px',
              borderRadius: '10px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <Search size={14} color={MISTY_SKY_TEXT_MUTED} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索题干..."
              aria-label="搜索题干"
              style={{
                flex: 1,
                border: 'none',
                outline: 'none',
                fontSize: '12.5px',
                color: mistySkyTokens.textPrimary,
                background: 'transparent',
              }}
            />
          </div>

          <select
            aria-label="按公司筛选"
            value={companyFilter}
            onChange={(e) => setCompanyFilter(e.target.value)}
            style={{
              height: '34px',
              padding: '0 10px',
              borderRadius: '10px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: mistySkyTokens.textPrimary,
              fontSize: '12.5px',
              cursor: 'pointer',
            }}
          >
            <option value="all">全部公司</option>
            {companies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            aria-label="按轮次筛选"
            value={roundFilter}
            onChange={(e) => setRoundFilter(e.target.value as InterviewRound | 'all')}
            style={{
              height: '34px',
              padding: '0 10px',
              borderRadius: '10px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: mistySkyTokens.textPrimary,
              fontSize: '12.5px',
              cursor: 'pointer',
            }}
          >
            <option value="all">全部轮次</option>
            {ROUND_META.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>

          <select
            aria-label="按状态筛选"
            value={masteryFilter}
            onChange={(e) => setMasteryFilter(e.target.value as InterviewMastery | 'all')}
            style={{
              height: '34px',
              padding: '0 10px',
              borderRadius: '10px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              color: mistySkyTokens.textPrimary,
              fontSize: '12.5px',
              cursor: 'pointer',
            }}
          >
            <option value="all">全部状态</option>
            <option value="unprepared">未准备</option>
            <option value="fuzzy">模糊</option>
            <option value="mastered">已掌握</option>
          </select>
        </div>

        <div
          style={{
            borderRadius: '12px',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            overflow: 'hidden',
            backgroundColor: '#FFFFFF',
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <thead>
              <tr
                style={{
                  backgroundColor: '#F8FAFC',
                  borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
                  textAlign: 'left',
                  fontSize: '12px',
                  color: MISTY_SKY_TEXT_MUTED,
                }}
              >
                <th style={{ padding: '11px 16px', fontWeight: 500, width: '44%' }}>题目</th>
                <th style={{ padding: '11px 12px', fontWeight: 500, width: '12%' }}>公司</th>
                <th style={{ padding: '11px 12px', fontWeight: 500, width: '9%' }}>轮次</th>
                <th style={{ padding: '11px 12px', fontWeight: 500, width: '10%' }}>题型</th>
                <th style={{ padding: '11px 12px', fontWeight: 500, width: '7%' }}>频次</th>
                <th style={{ padding: '11px 12px', fontWeight: 500, width: '10%' }}>来源</th>
                <th style={{ padding: '11px 16px', fontWeight: 500, width: '8%', textAlign: 'right' }}>掌握状态</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    style={{
                      padding: '44px 16px',
                      textAlign: 'center',
                      fontSize: '13px',
                      color: MISTY_SKY_TEXT_MUTED,
                    }}
                  >
                    暂无沉淀真题，可在岗位详情的「面经」标签页点击「查看面经」触发采集
                  </td>
                </tr>
              ) : (
                filtered.map((item) => {
                  const roundLabel = ROUND_META.find((r) => r.key === item.round)?.label ?? item.round;
                  const masteryMeta = MASTERY_META[item.mastery];
                  const isExpanded = expandedId === item.id;

                  return (
                    <tr
                      key={item.id}
                      onClick={() => setExpandedId((prev) => (prev === item.id ? null : item.id))}
                      style={{
                        borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
                        cursor: 'pointer',
                        backgroundColor: isExpanded ? '#FAFCFF' : '#FFFFFF',
                        verticalAlign: 'top',
                      }}
                    >
                      <td style={{ padding: '14px 16px' }}>
                        <div
                          style={{
                            fontSize: '13px',
                            fontWeight: 600,
                            color: mistySkyTokens.textPrimary,
                            lineHeight: 1.5,
                          }}
                        >
                          {item.question}
                        </div>
                        {isExpanded && (
                          <div
                            style={{
                              marginTop: '10px',
                              padding: '10px 12px',
                              borderRadius: '8px',
                              backgroundColor: '#F8FAFC',
                              border: `1px solid ${mistySkyTokens.dividerColor}`,
                              fontSize: '12px',
                              color: MISTY_SKY_TEXT_SECONDARY,
                              lineHeight: 1.65,
                              whiteSpace: 'pre-line',
                            }}
                          >
                            {item.answerOutline}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '14px 12px', fontSize: '12.5px', color: MISTY_SKY_TEXT_SECONDARY }}>
                        {item.company}
                      </td>
                      <td style={{ padding: '14px 12px' }}>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '2px 8px',
                            borderRadius: '6px',
                            backgroundColor: mistySkyTokens.pillBg,
                            color: mistySkyTokens.accentColor,
                            fontSize: '11px',
                            fontWeight: 600,
                          }}
                        >
                          {roundLabel}
                        </span>
                      </td>
                      <td style={{ padding: '14px 12px', fontSize: '12.5px', color: MISTY_SKY_TEXT_SECONDARY }}>
                        {item.category}
                      </td>
                      <td
                        style={{
                          padding: '14px 12px',
                          fontSize: '12.5px',
                          fontWeight: 600,
                          color: mistySkyTokens.accentColor,
                        }}
                      >
                        {item.frequency} 次
                      </td>
                      <td style={{ padding: '14px 12px', fontSize: '12px', color: MISTY_SKY_TEXT_MUTED }}>
                        {item.sources.join(' / ') || '未知'}
                      </td>
                      <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdateMastery(item.id, masteryMeta.next);
                          }}
                          style={{
                            padding: '3px 10px',
                            borderRadius: '9999px',
                            border: `1px solid ${masteryMeta.border}`,
                            backgroundColor: masteryMeta.bg,
                            color: masteryMeta.color,
                            fontSize: '11px',
                            fontWeight: 600,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {masteryMeta.label}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
