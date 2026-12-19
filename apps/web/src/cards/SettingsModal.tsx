import { useEffect, useState } from 'react';
import { Check, RefreshCw, Sparkles, Terminal, X } from 'lucide-react';
import type {
  AgentRuntimeType,
  CodexCatalogState,
  CodexReasoningEffort,
  CodexRuntimeConfig,
  ModelConfiguration,
  WebSettings,
} from '@paochi/contracts';
import { mistySkyTokens, MISTY_SKY_TEXT_MUTED, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

export type ModalTab = 'delivery' | 'ai' | 'memory';

interface SettingsModalProps {
  settings: WebSettings;
  initialTab?: ModalTab;
  preferenceText: string;
  resumeText: string;
  modelConfigured: boolean;
  codexCatalog?: CodexCatalogState;
  refreshingCodex?: boolean;
  onChange: (next: WebSettings) => void;
  onSaveModel: (config: ModelConfiguration) => Promise<void>;
  onApplyCodexConfig?: (config: CodexRuntimeConfig) => Promise<void> | void;
  onRefreshCodexModels?: () => Promise<void> | void;
  onSaveMemory: (input: { preferenceText: string; resumeText: string }) => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  initialTab,
  preferenceText,
  resumeText,
  modelConfigured,
  codexCatalog,
  refreshingCodex = false,
  onChange,
  onSaveModel,
  onApplyCodexConfig,
  onRefreshCodexModels,
  onSaveMemory,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<ModalTab>(initialTab ?? settings.activeSection);
  const [prefDraft, setPrefDraft] = useState(preferenceText);
  const [resumeDraft, setResumeDraft] = useState(resumeText);
  const [savedNotice, setSavedNotice] = useState('');

  const activeRuntime: AgentRuntimeType = settings.ai.activeRuntime ?? 'paochi';
  const codexConfig: CodexRuntimeConfig = settings.ai.codexConfig ?? {
    modelSlug: 'gpt-6.1-sol',
    reasoningEffort: 'medium',
  };
  const codexModels = (codexCatalog?.models ?? []).filter((m) => m.source === 'codex');
  const magpieModels = (codexCatalog?.models ?? []).filter((m) => m.source === 'magpie');
  const codexConnected = Boolean(codexCatalog?.connected);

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

  const setRuntime = (runtime: AgentRuntimeType) => {
    onChange({
      ...settings,
      ai: {
        ...settings.ai,
        activeRuntime: runtime,
      },
    });
    setSavedNotice('');
  };

  const updateCodexConfig = (patch: Partial<CodexRuntimeConfig>) => {
    onChange({
      ...settings,
      ai: {
        ...settings.ai,
        activeRuntime: 'codex',
        codexConfig: {
          ...codexConfig,
          ...patch,
        },
      },
    });
    setSavedNotice('');
  };

  const handleSaveModelClick = async () => {
    const cfg = settings.ai.modelConfig;
    if (!cfg?.model || !cfg?.baseUrl || !cfg?.key) return;
    await onSaveModel(cfg);
    setSavedNotice('已保存');
  };

  const handleApplyCodexClick = async () => {
    await onApplyCodexConfig?.(codexConfig);
    setSavedNotice('已应用 Codex 配置');
  };

  const handleSaveMemoryClick = async () => {
    await onSaveMemory({ preferenceText: prefDraft, resumeText: resumeDraft });
    setSavedNotice('已同步');
  };

  const aiStatusConnected = activeRuntime === 'codex' ? codexConnected : modelConfigured;
  const aiStatusLabel =
    activeRuntime === 'codex'
      ? codexConnected
        ? '已连接'
        : '本地继承'
      : modelConfigured
        ? '已连接'
        : '未配置';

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
          width: '680px',
          maxWidth: '92vw',
          height: '520px',
          maxHeight: '88vh',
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
                    backgroundColor: aiStatusConnected ? '#ECFDF5' : mistySkyTokens.pillBg,
                    color: aiStatusConnected ? '#2E7D5B' : mistySkyTokens.accentColor,
                  }}
                >
                  {aiStatusLabel}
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
                <div
                  role="radiogroup"
                  aria-label="Agent 运行时选择"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '10px',
                  }}
                >
                  {(
                    [
                      {
                        key: 'paochi' as const,
                        title: 'Paochi',
                        desc: '自定义 API 配置 · 轻量对话',
                        icon: <Sparkles size={15} />,
                      },
                      {
                        key: 'codex' as const,
                        title: 'Codex',
                        desc: '本地继承 · Codex + Magpie 免填 Key',
                        icon: <Terminal size={15} />,
                      },
                    ] as const
                  ).map((card) => {
                    const selected = activeRuntime === card.key;
                    return (
                      <button
                        key={card.key}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setRuntime(card.key)}
                        style={{
                          textAlign: 'left',
                          padding: '12px 14px',
                          borderRadius: '12px',
                          border: selected
                            ? `1.5px solid ${mistySkyTokens.accentColor}`
                            : `1px solid ${mistySkyTokens.dividerColor}`,
                          backgroundColor: selected ? '#F5F9FF' : '#FFFFFF',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                          transition: 'all 150ms ease',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              fontSize: '13px',
                              fontWeight: 600,
                              color: mistySkyTokens.textPrimary,
                            }}
                          >
                            <span style={{ color: selected ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_SECONDARY }}>
                              {card.icon}
                            </span>
                            {card.title}
                          </span>
                          <span
                            style={{
                              width: '16px',
                              height: '16px',
                              borderRadius: '9999px',
                              border: selected
                                ? `1px solid ${mistySkyTokens.accentColor}`
                                : `1.5px solid #CBD5E1`,
                              backgroundColor: selected ? mistySkyTokens.accentColor : '#FFFFFF',
                              color: '#FFFFFF',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                            }}
                          >
                            {selected && <Check size={10} strokeWidth={3} />}
                          </span>
                        </div>
                        <span style={{ fontSize: '11px', color: MISTY_SKY_TEXT_MUTED, lineHeight: 1.45 }}>
                          {card.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {activeRuntime === 'paochi' ? (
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
                          padding: '7px 14px',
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
                ) : (
                  <>
                    <div
                      style={{
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: codexConnected ? '1px solid #BBF7D0' : `1px solid ${mistySkyTokens.dividerColor}`,
                        backgroundColor: codexConnected ? '#F0FDF4' : '#F8FAFC',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '12px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                        <span
                          style={{
                            width: '7px',
                            height: '7px',
                            borderRadius: '9999px',
                            backgroundColor: codexConnected ? '#16A34A' : mistySkyTokens.accentColor,
                            flexShrink: 0,
                          }}
                        />
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                          <span
                            style={{
                              fontSize: '12px',
                              fontWeight: 600,
                              color: codexConnected ? '#166534' : mistySkyTokens.textPrimary,
                            }}
                          >
                            {codexConnected
                              ? '本地 Codex 已连接 · 自动继承免填 Key'
                              : '本地 Codex 自动继承 · 免填 Key'}
                          </span>
                          <span style={{ fontSize: '11px', color: codexConnected ? '#15803D' : MISTY_SKY_TEXT_MUTED }}>
                            已同步 {codexModels.length} 个 Codex 模型 + {magpieModels.length} 个 Magpie 模型
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={refreshingCodex}
                        onClick={() => void onRefreshCodexModels?.()}
                        style={{
                          padding: '5px 10px',
                          borderRadius: '8px',
                          border: `1px solid ${mistySkyTokens.dividerColor}`,
                          backgroundColor: '#FFFFFF',
                          color: mistySkyTokens.textPrimary,
                          fontSize: '11px',
                          fontWeight: 500,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          cursor: refreshingCodex ? 'wait' : 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        <RefreshCw size={12} />
                        <span>{refreshingCodex ? '刷新中' : '刷新模型列表'}</span>
                      </button>
                    </div>

                    <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                      <span style={{ fontWeight: 500 }}>继承模型选择（Codex 模型 + Magpie 模型）</span>
                      <select
                        aria-label="继承模型选择"
                        value={codexConfig.modelSlug}
                        onChange={(e) => {
                          const slug = e.target.value;
                          const matched = (codexCatalog?.models ?? []).find((m) => m.slug === slug);
                          updateCodexConfig({
                            modelSlug: slug,
                            reasoningEffort: matched?.defaultReasoningLevel ?? codexConfig.reasoningEffort,
                          });
                        }}
                        style={{
                          padding: '8px 10px',
                          borderRadius: '8px',
                          border: `1px solid ${mistySkyTokens.dividerColor}`,
                          fontSize: '13px',
                          backgroundColor: '#FFFFFF',
                          color: mistySkyTokens.textPrimary,
                        }}
                      >
                        {codexModels.length > 0 && (
                          <optgroup label="Codex 模型">
                            {codexModels.map((m) => (
                              <option key={m.slug} value={m.slug}>
                                {m.displayName} ({m.slug})
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {magpieModels.length > 0 && (
                          <optgroup label="Magpie 模型">
                            {magpieModels.map((m) => (
                              <option key={m.slug} value={m.slug}>
                                {m.displayName} ({m.slug})
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {codexModels.length === 0 && magpieModels.length === 0 && (
                          <option value={codexConfig.modelSlug}>{codexConfig.modelSlug}</option>
                        )}
                      </select>
                    </label>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
                      <span style={{ fontWeight: 500 }}>推理强度（可选）</span>
                      <div
                        role="radiogroup"
                        aria-label="Codex 推理强度"
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 1fr 1fr',
                          gap: '6px',
                          padding: '4px',
                          borderRadius: '10px',
                          backgroundColor: '#F1F5F9',
                        }}
                      >
                        {(
                          [
                            { key: 'low', label: '低' },
                            { key: 'medium', label: '中' },
                            { key: 'high', label: '高' },
                          ] as { key: CodexReasoningEffort; label: string }[]
                        ).map((opt) => {
                          const levels = codexCatalog?.models.find(m => m.slug === codexConfig.modelSlug)?.supportedReasoningLevels;
                          const active = codexConfig.reasoningEffort === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              disabled={!!levels?.length && !levels.includes(opt.key)}
                              onClick={() => updateCodexConfig({ reasoningEffort: opt.key })}
                              style={{
                                padding: '6px 0',
                                borderRadius: '7px',
                                border: 'none',
                                backgroundColor: active ? '#FFFFFF' : 'transparent',
                                color: active ? mistySkyTokens.textPrimary : MISTY_SKY_TEXT_SECONDARY,
                                fontSize: '12px',
                                fontWeight: active ? 600 : 500,
                                boxShadow: active ? '0 1px 3px rgba(51, 65, 85, 0.08)' : 'none',
                                cursor: 'pointer',
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 'auto', paddingTop: '6px' }}>
                      <button
                        type="button"
                        onClick={() => void handleApplyCodexClick()}
                        style={{
                          padding: '7px 14px',
                          borderRadius: '8px',
                          border: 'none',
                          backgroundColor: mistySkyTokens.accentColor,
                          color: '#FFFFFF',
                          fontSize: '12px',
                          fontWeight: 500,
                          cursor: 'pointer',
                        }}
                      >
                        应用 Codex 配置
                      </button>
                    </div>
                  </>
                )}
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
