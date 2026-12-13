import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { ModelConfiguration, WebSettings } from '@paochi/contracts';
import { mistySkyTokens, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

export type ModalTab = 'delivery' | 'ai' | 'memory';

interface SettingsModalProps {
  settings: WebSettings;
  initialTab?: ModalTab;
  preferenceText: string;
  resumeText: string;
  modelConfigured: boolean;
  onChange: (next: WebSettings) => void;
  onSaveModel: (config: ModelConfiguration) => Promise<void>;
  onSaveMemory: (input: { preferenceText: string; resumeText: string }) => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  initialTab,
  preferenceText,
  resumeText,
  modelConfigured,
  onChange,
  onSaveModel,
  onSaveMemory,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<ModalTab>(initialTab ?? settings.activeSection);
  const [prefDraft, setPrefDraft] = useState(preferenceText);
  const [resumeDraft, setResumeDraft] = useState(resumeText);
  const [savedNotice, setSavedNotice] = useState('');

  useEffect(() => {
    if (settings.open) {
      setTab(initialTab ?? settings.activeSection);
      setPrefDraft(preferenceText);
      setResumeDraft(resumeText);
      setSavedNotice('');
    }
    // Only reset modal tab & drafts when the modal opens or target tab changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.open, initialTab]);

  if (!settings.open) return null;

  const setSection = (nextTab: ModalTab) => {
    setTab(nextTab);
    if (nextTab === 'delivery' || nextTab === 'ai') {
      onChange({ ...settings, activeSection: nextTab });
    }
    if (nextTab === 'memory') {
      setPrefDraft(preferenceText);
      setResumeDraft(resumeText);
    }
    setSavedNotice('');
  };

  const handleSaveModelClick = async () => {
    const cfg = settings.ai.modelConfig;
    if (!cfg?.model || !cfg?.baseUrl || !cfg?.key) return;
    await onSaveModel(cfg);
    setSavedNotice('已保存');
  };

  const handleSaveMemoryClick = async () => {
    await onSaveMemory({ preferenceText: prefDraft, resumeText: resumeDraft });
    setSavedNotice('已同步');
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        backgroundColor: 'rgba(51, 65, 85, 0.18)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '660px',
          maxWidth: '92vw',
          height: '460px',
          borderRadius: '16px',
          backgroundColor: '#FFFFFF',
          border: `1px solid ${mistySkyTokens.dividerColor}`,
          boxShadow: '0 20px 50px rgba(51, 65, 85, 0.16)',
          display: 'flex',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: '168px',
            backgroundColor: mistySkyTokens.leftPaneBg,
            borderRight: `1px solid ${mistySkyTokens.dividerColor}`,
            padding: '18px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          <div style={{ fontSize: '14px', fontWeight: 600, padding: '0 10px 10px 10px' }}>设置</div>

          {(
            [
              { key: 'delivery', label: '投递规则' },
              { key: 'ai', label: 'AI 配置' },
              { key: 'memory', label: '记忆档案' },
            ] as const
          ).map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setSection(item.key)}
                style={{
                  textAlign: 'left',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: active ? mistySkyTokens.detailPaneBg : 'transparent',
                  color: active ? mistySkyTokens.accentColor : mistySkyTokens.textPrimary,
                  fontWeight: active ? 600 : 500,
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <div
            style={{
              height: '52px',
              padding: '0 20px',
              borderBottom: `1px solid ${mistySkyTokens.dividerColor}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '14px', fontWeight: 600 }}>
                {tab === 'delivery' ? '投递规则' : tab === 'ai' ? 'AI 配置' : '记忆档案'}
              </span>
              {tab === 'ai' && (
                <span
                  style={{
                    fontSize: '11px',
                    padding: '2px 8px',
                    borderRadius: '9999px',
                    backgroundColor: modelConfigured ? '#ECFDF5' : mistySkyTokens.pillBg,
                    color: modelConfigured ? '#2E7D5B' : mistySkyTokens.accentColor,
                  }}
                >
                  {modelConfigured ? '已连接' : '未配置'}
                </span>
              )}
              {savedNotice && (
                <span style={{ fontSize: '11px', color: '#2E7D5B' }}>{savedNotice}</span>
              )}
            </div>
            <button
              type="button"
              aria-label="关闭设置"
              onClick={onClose}
              style={{
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                padding: '4px',
                borderRadius: '6px',
                color: MISTY_SKY_TEXT_SECONDARY,
              }}
            >
              <X size={16} />
            </button>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {tab === 'delivery' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <span style={{ fontWeight: 500 }}>默认简历</span>
                  <input
                    type="text"
                    value={settings.delivery.defaultResumeName}
                    onChange={(e) =>
                      onChange({
                        ...settings,
                        delivery: { ...settings.delivery, defaultResumeName: e.target.value },
                      })
                    }
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      fontSize: '13px',
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <span style={{ fontWeight: 500 }}>批量发送间隔 (ms)</span>
                  <input
                    type="number"
                    min={500}
                    max={30000}
                    step={500}
                    value={settings.delivery.batchIntervalMs}
                    onChange={(e) =>
                      onChange({
                        ...settings,
                        delivery: {
                          ...settings.delivery,
                          batchIntervalMs: Number(e.target.value) || 2500,
                        },
                      })
                    }
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      fontSize: '13px',
                    }}
                  />
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: '13px',
                    paddingTop: '4px',
                  }}
                >
                  <span style={{ fontWeight: 500 }}>直投前确认</span>
                  <input
                    type="checkbox"
                    checked={settings.delivery.confirmBeforeDirectApply}
                    onChange={(e) =>
                      onChange({
                        ...settings,
                        delivery: { ...settings.delivery, confirmBeforeDirectApply: e.target.checked },
                      })
                    }
                    style={{ width: '16px', height: '16px', accentColor: mistySkyTokens.accentColor }}
                  />
                </label>
              </>
            )}

            {tab === 'ai' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <span style={{ fontWeight: 500 }}>模型协议</span>
                  <select
                    value={settings.ai.modelConfig?.protocol ?? 'Chat-Completetions'}
                    onChange={(e) =>
                      onChange({
                        ...settings,
                        ai: {
                          ...settings.ai,
                          modelConfig: {
                            key: settings.ai.modelConfig?.key ?? '',
                            baseUrl: settings.ai.modelConfig?.baseUrl ?? 'https://api.openai.com/v1',
                            model: settings.ai.modelConfig?.model ?? 'gpt-4o-mini',
                            protocol: e.target.value as 'Response' | 'Chat-Completetions' | 'Anthropic Messeages',
                          },
                        },
                      })
                    }
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      fontSize: '13px',
                      backgroundColor: '#FFFFFF',
                    }}
                  >
                    <option value="Chat-Completetions">Chat-Completetions</option>
                    <option value="Response">Response</option>
                    <option value="Anthropic Messeages">Anthropic Messeages</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <span style={{ fontWeight: 500 }}>模型名称</span>
                  <input
                    type="text"
                    value={settings.ai.modelConfig?.model ?? 'gpt-4o-mini'}
                    onChange={(e) =>
                      onChange({
                        ...settings,
                        ai: {
                          ...settings.ai,
                          modelConfig: {
                            key: settings.ai.modelConfig?.key ?? '',
                            baseUrl: settings.ai.modelConfig?.baseUrl ?? 'https://api.openai.com/v1',
                            protocol: settings.ai.modelConfig?.protocol ?? 'Chat-Completetions',
                            model: e.target.value,
                          },
                        },
                      })
                    }
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      fontSize: '13px',
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <span style={{ fontWeight: 500 }}>API Base URL</span>
                  <input
                    type="url"
                    value={settings.ai.modelConfig?.baseUrl ?? 'https://api.openai.com/v1'}
                    onChange={(e) =>
                      onChange({
                        ...settings,
                        ai: {
                          ...settings.ai,
                          modelConfig: {
                            key: settings.ai.modelConfig?.key ?? '',
                            model: settings.ai.modelConfig?.model ?? 'gpt-4o-mini',
                            protocol: settings.ai.modelConfig?.protocol ?? 'Chat-Completetions',
                            baseUrl: e.target.value,
                          },
                        },
                      })
                    }
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      fontSize: '13px',
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <span style={{ fontWeight: 500 }}>API Key</span>
                  <input
                    type="password"
                    value={settings.ai.modelConfig?.key ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...settings,
                        ai: {
                          ...settings.ai,
                          modelConfig: {
                            model: settings.ai.modelConfig?.model ?? 'gpt-4o-mini',
                            baseUrl: settings.ai.modelConfig?.baseUrl ?? 'https://api.openai.com/v1',
                            protocol: settings.ai.modelConfig?.protocol ?? 'Chat-Completetions',
                            key: e.target.value,
                          },
                        },
                      })
                    }
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      fontSize: '13px',
                    }}
                  />
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={handleSaveModelClick}
                    style={{
                      padding: '6px 14px',
                      borderRadius: '8px',
                      border: 'none',
                      backgroundColor: mistySkyTokens.accentColor,
                      color: '#FFFFFF',
                      fontSize: '12px',
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    保存模型配置
                  </button>
                </div>
              </>
            )}

            {tab === 'memory' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <span style={{ fontWeight: 500 }}>求职偏好 (Preference)</span>
                  <textarea
                    rows={4}
                    value={prefDraft}
                    onChange={(e) => setPrefDraft(e.target.value)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      fontSize: '13px',
                      resize: 'vertical',
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                  <span style={{ fontWeight: 500 }}>个人简历 (Resume)</span>
                  <textarea
                    rows={5}
                    value={resumeDraft}
                    onChange={(e) => setResumeDraft(e.target.value)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: `1px solid ${mistySkyTokens.dividerColor}`,
                      fontSize: '13px',
                      resize: 'vertical',
                    }}
                  />
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={handleSaveMemoryClick}
                    style={{
                      padding: '6px 14px',
                      borderRadius: '8px',
                      border: 'none',
                      backgroundColor: mistySkyTokens.accentColor,
                      color: '#FFFFFF',
                      fontSize: '12px',
                      fontWeight: 500,
                      cursor: 'pointer',
                    }}
                  >
                    同步记忆档案
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
