import { useEffect, useMemo, useState } from 'react';
import type { InterviewMastery, InterviewQuestion, InterviewRound } from '@paochi/contracts';
import { MASTERY_META, ROUND_META } from './InterviewCampaignPanel.tsx';
import { mistySkyTokens, MISTY_SKY_TEXT_MUTED, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

interface InterviewFlashcardPanelProps {
  questions: InterviewQuestion[];
  onUpdateMastery: (questionId: string, next: InterviewMastery) => void;
  onGoToCampaign?: () => void;
}

const FILTER_OPTIONS: { key: InterviewRound | 'all'; label: string }[] = [
  { key: 'all', label: '全部轮次' },
  { key: 'written', label: '仅刷笔试' },
  { key: 'round1', label: '仅刷一面' },
  { key: 'round2', label: '仅刷二面' },
  { key: 'hr', label: '仅刷 HR' },
];

export function InterviewFlashcardPanel({
  questions,
  onUpdateMastery,
  onGoToCampaign,
}: InterviewFlashcardPanelProps) {
  const [roundFilter, setRoundFilter] = useState<InterviewRound | 'all'>('all');
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);

  const deck = useMemo(
    () => (roundFilter === 'all' ? questions : questions.filter((q) => q.round === roundFilter)),
    [questions, roundFilter],
  );

  useEffect(() => {
    setIndex(0);
    setFlipped(false);
  }, [roundFilter, questions.length]);

  if (questions.length === 0) {
    return (
      <div
        style={{
          marginTop: '20px',
          padding: '44px 24px',
          borderRadius: '16px',
          border: `1px dashed ${mistySkyTokens.dividerColor}`,
          backgroundColor: '#FFFFFF',
          textAlign: 'center',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '12px',
        }}
      >
        <div style={{ fontSize: '14px', fontWeight: 600, color: mistySkyTokens.textPrimary }}>
          暂无可练习的真题卡组
        </div>
        <div style={{ fontSize: '12px', color: MISTY_SKY_TEXT_MUTED }}>
          先在「面经」标签页触发抓取后，即可在此按轮次翻转自测。
        </div>
        {onGoToCampaign && (
          <button
            type="button"
            onClick={onGoToCampaign}
            style={{
              height: '34px',
              padding: '0 16px',
              borderRadius: '9px',
              border: 'none',
              backgroundColor: mistySkyTokens.accentColor,
              color: '#FFFFFF',
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            前往面经页
          </button>
        )}
      </div>
    );
  }

  const safeIndex = deck.length > 0 ? Math.min(index, deck.length - 1) : 0;
  const current = deck[safeIndex] ?? null;

  const handleRate = (mastery: InterviewMastery) => {
    if (!current) return;
    onUpdateMastery(current.id, mastery);
    setFlipped(false);
    if (deck.length > 1) {
      setIndex((prev) => (prev + 1) % deck.length);
    }
  };

  return (
    <div style={{ marginTop: '20px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13px', fontWeight: 600, color: mistySkyTokens.textPrimary }}>通关速练</span>
          <div
            style={{
              display: 'inline-flex',
              padding: '3px',
              borderRadius: '10px',
              backgroundColor: '#EFF3F8',
              gap: '2px',
            }}
          >
            {FILTER_OPTIONS.map((opt) => {
              const active = roundFilter === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setRoundFilter(opt.key)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: '7px',
                    border: 'none',
                    backgroundColor: active ? '#FFFFFF' : 'transparent',
                    color: active ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_SECONDARY,
                    fontSize: '12px',
                    fontWeight: active ? 600 : 500,
                    boxShadow: active ? '0 1px 2px rgba(51, 65, 85, 0.08)' : 'none',
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <span style={{ fontSize: '12px', color: MISTY_SKY_TEXT_MUTED, fontWeight: 500 }}>
          {deck.length > 0 ? `${safeIndex + 1} / ${deck.length}` : '0 / 0'}
        </span>
      </div>

      {!current ? (
        <div
          style={{
            padding: '40px 20px',
            borderRadius: '14px',
            border: `1px dashed ${mistySkyTokens.dividerColor}`,
            textAlign: 'center',
            fontSize: '12px',
            color: MISTY_SKY_TEXT_MUTED,
          }}
        >
          该轮次暂无题目
        </div>
      ) : (
        <>
          <div
            style={{
              minHeight: '250px',
              padding: '24px 28px',
              borderRadius: '16px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              boxShadow: '0 6px 24px rgba(51, 65, 85, 0.04)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: '20px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 600,
                  padding: '3px 9px',
                  borderRadius: '7px',
                  backgroundColor: mistySkyTokens.pillBg,
                  color: mistySkyTokens.accentColor,
                }}
              >
                {ROUND_META.find((r) => r.key === current.round)?.label ?? current.round} · {current.category}
              </span>
              <span
                style={{
                  fontSize: '11px',
                  fontWeight: 500,
                  padding: '3px 9px',
                  borderRadius: '9999px',
                  backgroundColor: MASTERY_META[current.mastery].bg,
                  color: MASTERY_META[current.mastery].color,
                }}
              >
                当前：{MASTERY_META[current.mastery].label}
              </span>
            </div>

            <div
              style={{
                fontSize: '18px',
                fontWeight: 600,
                color: mistySkyTokens.textPrimary,
                lineHeight: 1.55,
              }}
            >
              {current.question}
            </div>

            {flipped ? (
              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: '12px',
                  backgroundColor: '#F8FAFC',
                  border: `1px solid ${mistySkyTokens.dividerColor}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div
                  style={{
                    fontSize: '13px',
                    color: MISTY_SKY_TEXT_SECONDARY,
                    lineHeight: 1.75,
                    whiteSpace: 'pre-line',
                  }}
                >
                  {current.answerOutline}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '11px', color: MISTY_SKY_TEXT_MUTED }}>
                    {current.frequency} 贴提及{current.sources.length > 0 ? ` · ${current.sources.join(' / ')}` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => setFlipped(false)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: mistySkyTokens.accentColor,
                      fontSize: '12px',
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    收起参考思路
                  </button>
                </div>
              </div>
            ) : (
              <div
                style={{
                  paddingTop: '18px',
                  borderTop: `1px dashed ${mistySkyTokens.dividerColor}`,
                  display: 'flex',
                  justifyContent: 'center',
                }}
              >
                <button
                  type="button"
                  onClick={() => setFlipped(true)}
                  style={{
                    height: '38px',
                    padding: '0 22px',
                    borderRadius: '10px',
                    border: 'none',
                    backgroundColor: mistySkyTokens.accentColor,
                    color: '#FFFFFF',
                    fontSize: '13px',
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  翻面查看参考思路
                </button>
              </div>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '12px' }}>
            <button
              type="button"
              onClick={() => handleRate('unprepared')}
              style={{
                height: '40px',
                borderRadius: '10px',
                border: '1px solid #FECACA',
                backgroundColor: '#FEF2F2',
                color: '#DC2626',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              不会
            </button>
            <button
              type="button"
              onClick={() => handleRate('fuzzy')}
              style={{
                height: '40px',
                borderRadius: '10px',
                border: '1px solid #FDE68A',
                backgroundColor: '#FEFCE8',
                color: '#B45309',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              模糊
            </button>
            <button
              type="button"
              onClick={() => handleRate('mastered')}
              style={{
                height: '40px',
                borderRadius: '10px',
                border: '1px solid #BBF7D0',
                backgroundColor: '#ECFDF5',
                color: '#15803D',
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              已掌握
            </button>
          </div>
        </>
      )}
    </div>
  );
}
