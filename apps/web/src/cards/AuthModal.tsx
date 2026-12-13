import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { AuthCredentialsInput } from '@paochi/contracts';
import { mistySkyTokens, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

interface AuthModalProps {
  open: boolean;
  onLogin: (input: AuthCredentialsInput) => Promise<void>;
  onRegister: (input: AuthCredentialsInput) => Promise<void>;
  onClose: () => void;
}

export function AuthModal({ open, onLogin, onRegister, onClose }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await onLogin({ username, password });
      } else {
        await onRegister({ username, password });
      }
      setUsername('');
      setPassword('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '认证失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 65,
        backgroundColor: 'rgba(51, 65, 85, 0.18)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '360px',
          maxWidth: '92vw',
          borderRadius: '16px',
          backgroundColor: '#FFFFFF',
          border: `1px solid ${mistySkyTokens.dividerColor}`,
          boxShadow: '0 20px 50px rgba(51, 65, 85, 0.16)',
          padding: '20px 22px 22px 22px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div
            style={{
              display: 'inline-flex',
              padding: '2px',
              borderRadius: '9999px',
              backgroundColor: '#E2E8F0',
              gap: '2px',
            }}
          >
            {(
              [
                { key: 'login', label: '登录' },
                { key: 'register', label: '注册' },
              ] as const
            ).map((item) => {
              const active = mode === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setMode(item.key);
                    setError('');
                  }}
                  style={{
                    padding: '4px 14px',
                    borderRadius: '9999px',
                    border: 'none',
                    fontSize: '12px',
                    fontWeight: active ? 600 : 500,
                    backgroundColor: active ? '#FFFFFF' : 'transparent',
                    color: active ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_SECONDARY,
                    cursor: 'pointer',
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            aria-label="关闭登录"
            onClick={onClose}
            style={{
              border: 'none',
              background: 'transparent',
              padding: '4px',
              color: MISTY_SKY_TEXT_SECONDARY,
              cursor: 'pointer',
            }}
          >
            <X size={16} />
          </button>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
          <span style={{ fontWeight: 500 }}>用户名</span>
          <input
            type="text"
            required
            minLength={2}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            style={{
              padding: '8px 10px',
              borderRadius: '8px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              fontSize: '13px',
            }}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '13px' }}>
          <span style={{ fontWeight: 500 }}>密码</span>
          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{
              padding: '8px 10px',
              borderRadius: '8px',
              border: `1px solid ${mistySkyTokens.dividerColor}`,
              fontSize: '13px',
            }}
          />
        </label>

        {error && (
          <div style={{ fontSize: '12px', color: '#DC2626' }}>{error}</div>
        )}

        <button
          type="submit"
          disabled={submitting}
          style={{
            marginTop: '4px',
            padding: '9px 14px',
            borderRadius: '10px',
            border: 'none',
            backgroundColor: mistySkyTokens.accentColor,
            color: '#FFFFFF',
            fontSize: '13px',
            fontWeight: 600,
            cursor: submitting ? 'wait' : 'pointer',
          }}
        >
          {mode === 'login' ? '登录' : '注册并登录'}
        </button>
      </form>
    </div>
  );
}
