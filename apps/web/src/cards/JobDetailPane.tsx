import { useRef } from 'react';
import { Plus, Check, Send, MapPin, Building2, Clock, ExternalLink, FileUp } from 'lucide-react';
import type { WebJobItem } from '../data/workbench-data.ts';
import {
  mistySkyTokens,
  MISTY_SKY_SUCCESS_BG,
  MISTY_SKY_SUCCESS_TEXT,
  MISTY_SKY_TEXT_MUTED,
  MISTY_SKY_TEXT_SECONDARY,
} from '../theme/misty-sky.ts';

interface JobDetailPaneProps {
  job: WebJobItem | null;
  inQueue: boolean;
  bottomPaddingPx?: number;
  showEmptyResumeUpload?: boolean;
  uploadingResume?: boolean;
  onUploadResumeFile?: (file: File) => void;
  onAddToQueue: (jobId: string) => void;
  onDirectApply: (jobId: string) => void;
}

export function JobDetailPane({
  job,
  inQueue,
  bottomPaddingPx = 100,
  showEmptyResumeUpload = false,
  uploadingResume = false,
  onUploadResumeFile,
  onAddToQueue,
  onDirectApply,
}: JobDetailPaneProps) {
  const emptyFileRef = useRef<HTMLInputElement | null>(null);

  if (!job) {
    if (showEmptyResumeUpload && onUploadResumeFile) {
      return (
        <div
          style={{
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: `32px 32px ${bottomPaddingPx}px 32px`,
            backgroundColor: mistySkyTokens.detailPaneBg,
          }}
        >
          <input
            ref={emptyFileRef}
            type="file"
            accept="application/pdf,.pdf"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadResumeFile(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={uploadingResume}
            onClick={() => emptyFileRef.current?.click()}
            style={{
              width: 'min(420px, 90%)',
              padding: '44px 32px',
              borderRadius: '18px',
              border: `1.5px dashed ${mistySkyTokens.dividerColor}`,
              backgroundColor: '#FFFFFF',
              boxShadow: '0 8px 28px rgba(51, 65, 85, 0.05)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '14px',
              cursor: uploadingResume ? 'wait' : 'pointer',
            }}
          >
            <span
              style={{
                width: '48px',
                height: '48px',
                borderRadius: '14px',
                backgroundColor: mistySkyTokens.pillBg,
                color: mistySkyTokens.accentColor,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <FileUp size={22} />
            </span>
            <span style={{ fontSize: '15px', fontWeight: 600, color: mistySkyTokens.textPrimary }}>
              {uploadingResume ? '正在解析简历...' : '上传首份 PDF 简历'}
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '7px 18px',
                borderRadius: '9999px',
                backgroundColor: mistySkyTokens.accentColor,
                color: '#FFFFFF',
                fontSize: '12px',
                fontWeight: 500,
              }}
            >
              上传 PDF 文件
            </span>
          </button>
        </div>
      );
    }

    return (
      <div
        style={{
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: MISTY_SKY_TEXT_MUTED,
          fontSize: '13px',
        }}
      >
        暂无岗位
      </div>
    );
  }

  return (
    <div
      key={job.id}
      style={{
        height: '100%',
        overflowY: 'auto',
        padding: `32px 44px ${bottomPaddingPx}px 44px`,
        backgroundColor: mistySkyTokens.detailPaneBg,
        transition: 'padding-bottom 200ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      <div style={{ maxWidth: '780px', margin: '0 auto' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '16px',
            paddingBottom: '20px',
            borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
          }}
        >
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h1
                style={{
                  margin: 0,
                  fontSize: '20px',
                  fontWeight: 600,
                  color: mistySkyTokens.textPrimary,
                  lineHeight: 1.35,
                }}
              >
                {job.title}
              </h1>
              <span
                style={{
                  fontSize: '12px',
                  fontWeight: 600,
                  padding: '3px 10px',
                  borderRadius: '9999px',
                  backgroundColor: mistySkyTokens.pillBg,
                  color: mistySkyTokens.accentColor,
                }}
              >
                匹配度 {job.matchScore}%
              </span>
            </div>

            <div
              style={{
                marginTop: '10px',
                display: 'flex',
                alignItems: 'center',
                gap: '16px',
                fontSize: '13px',
                color: MISTY_SKY_TEXT_SECONDARY,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: '15px', fontWeight: 600, color: mistySkyTokens.accentColor }}>
                {job.salary}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <Building2 size={14} />
                {job.company}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <MapPin size={14} />
                {job.location}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: MISTY_SKY_TEXT_MUTED }}>
                <Clock size={13} />
                {job.updatedAt}
              </span>
            </div>

            <div style={{ marginTop: '12px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {job.tags.map((tag) => (
                <span
                  key={tag}
                  style={{
                    fontSize: '12px',
                    padding: '3px 10px',
                    borderRadius: '9999px',
                    backgroundColor: '#F1F5F9',
                    color: MISTY_SKY_TEXT_SECONDARY,
                  }}
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => onAddToQueue(job.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '8px 14px',
                borderRadius: '9999px',
                border: `1px solid ${inQueue ? mistySkyTokens.accentColor : mistySkyTokens.dividerColor}`,
                backgroundColor: inQueue ? mistySkyTokens.pillBg : '#FFFFFF',
                color: inQueue ? mistySkyTokens.accentColor : mistySkyTokens.textPrimary,
                fontSize: '13px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {inQueue ? <Check size={14} /> : <Plus size={14} />}
              {inQueue ? '已在队列' : '加入队列'}
            </button>

            <button
              type="button"
              disabled={job.applied}
              onClick={() => onDirectApply(job.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '8px 18px',
                borderRadius: '9999px',
                border: 'none',
                backgroundColor: job.applied ? MISTY_SKY_SUCCESS_BG : mistySkyTokens.accentColor,
                color: job.applied ? MISTY_SKY_SUCCESS_TEXT : '#FFFFFF',
                fontSize: '13px',
                fontWeight: 500,
                cursor: job.applied ? 'default' : 'pointer',
              }}
            >
              {job.applied ? <Check size={14} /> : <Send size={14} />}
              {job.applied ? '已投递' : '直投'}
            </button>
          </div>
        </div>

        <div style={{ marginTop: '22px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {job.jdFull
            .replace(/^【([^】\n]+)】\s*(?=【\1】)/gm, '')
            .replace(/^【职位要求】\s*(?=【任职要求】)/gm, '')
            .split(/\n(?=【[^】]+】)/)
            .map((block) => block.trim())
            .filter(Boolean)
            .map((block, idx) => {
              const headingMatch = block.match(/^【([^】]+)】\s*\n?([\s\S]*)$/);
              const heading = headingMatch?.[1];
              const body = (headingMatch ? headingMatch[2] : block).trim();
              const highlightTerms = job.tags.filter((t) => t.length >= 2);
              const renderHighlighted = (text: string) => {
                if (highlightTerms.length === 0) return text;
                const pattern = new RegExp(`(${highlightTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
                return text.split(pattern).map((part, i) =>
                  highlightTerms.some((t) => t.toLowerCase() === part.toLowerCase()) ? (
                    <mark
                      key={i}
                      style={{
                        backgroundColor: mistySkyTokens.pillBg,
                        color: mistySkyTokens.accentColor,
                        padding: '0 4px',
                        borderRadius: '4px',
                        fontWeight: 500,
                      }}
                    >
                      {part}
                    </mark>
                  ) : (
                    part
                  ),
                );
              };

              return (
                <div
                  key={idx}
                  style={{
                    padding: heading ? '14px 16px' : '0',
                    borderRadius: heading ? '12px' : undefined,
                    border: heading ? `1px solid ${mistySkyTokens.dividerColor}` : undefined,
                    backgroundColor: heading ? '#FFFFFF' : 'transparent',
                  }}
                >
                  {heading && (
                    <div
                      style={{
                        fontSize: '16px',
                        fontWeight: 600,
                        color: mistySkyTokens.textPrimary,
                        marginBottom: '8px',
                      }}
                    >
                      {heading}
                    </div>
                  )}
                  <div
                    style={{
                      fontSize: '14px',
                      lineHeight: 1.8,
                      color: mistySkyTokens.textPrimary,
                      whiteSpace: 'pre-line',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {body.split(/\n+/).filter(Boolean).map((line, i) => (
                      <p key={i} style={{ margin: i ? '8px 0 0' : 0 }}>
                        {renderHighlighted(line)}
                      </p>
                    ))}
                  </div>
                </div>
              );
            })}
        </div>

        {job.sourceUrl && (
          <div style={{ marginTop: '20px', paddingTop: '14px', borderTop: `1px solid ${mistySkyTokens.dividerColor}` }}>
            <a
              href={job.sourceUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12px',
                color: mistySkyTokens.accentColor,
                textDecoration: 'none',
              }}
            >
              <ExternalLink size={13} />
              查看岗位原文
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
