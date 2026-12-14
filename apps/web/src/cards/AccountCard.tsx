import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal, LogOut, LogIn, Sliders, Cpu, BookOpen, FileText, User } from 'lucide-react';
import type { AuthUser } from '@paochi/contracts';
import { mistySkyTokens, MISTY_SKY_TEXT_MUTED, MISTY_SKY_TEXT_SECONDARY } from '../theme/misty-sky.ts';

export type AccountMenuTarget = 'delivery' | 'ai' | 'memory' | 'resumes';

interface AccountCardProps {
  user: AuthUser | null;
  collapsed: boolean;
  onOpenAuth: () => void;
  onOpenSettings: (section: AccountMenuTarget) => void;
  onLogout: () => void;
}

export function AccountCard({
  user,
  collapsed,
  onOpenAuth,
  onOpenSettings,
  onLogout,
}: AccountCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [menuOpen]);

  const avatarChar = user?.username.slice(0, 1).toUpperCase() ?? '';

  const renderMenu = () => {
    if (!menuOpen) return null;
    return (
      <div
        role="menu"
        style={{
          position: 'absolute',
          left: collapsed ? '0px' : '10px',
          bottom: collapsed ? '46px' : '62px',
          width: '216px',
          padding: '6px',
          borderRadius: '12px',
          backgroundColor: '#FFFFFF',
          border: `1px solid ${mistySkyTokens.dividerColor}`,
          boxShadow: '0 12px 32px rgba(51, 65, 85, 0.14)',
          display: 'flex',
          flexDirection: 'column',
          gap: '2px',
          zIndex: 55,
        }}
      >
        {(
          [
            { key: 'resumes', label: '简历库', icon: FileText },
            { key: 'delivery', label: '投递规则', icon: Sliders },
            { key: 'ai', label: 'AI 配置', icon: Cpu },
            { key: 'memory', label: '记忆档案', icon: BookOpen },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onOpenSettings(item.key);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 10px',
                borderRadius: '8px',
                border: 'none',
                backgroundColor: 'transparent',
                color: mistySkyTokens.textPrimary,
                fontSize: '12px',
                fontWeight: 500,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <Icon size={14} color={mistySkyTokens.accentColor} />
              <span>{item.label}</span>
            </button>
          );
        })}

        <div style={{ height: '1px', backgroundColor: mistySkyTokens.dividerColor, margin: '4px 6px' }} />

        {user ? (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              onLogout();
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '8px 10px',
              borderRadius: '8px',
              border: 'none',
              backgroundColor: 'transparent',
              color: '#DC2626',
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <LogOut size={14} />
            <span>退出登录</span>
          </button>
        ) : (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              onOpenAuth();
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '8px 10px',
              borderRadius: '8px',
              border: 'none',
              backgroundColor: 'transparent',
              color: mistySkyTokens.accentColor,
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <LogIn size={14} />
            <span>登录</span>
          </button>
        )}
      </div>
    );
  };

  if (collapsed) {
    return (
      <div
        ref={containerRef}
        style={{
          position: 'fixed',
          left: '14px',
          bottom: '16px',
          zIndex: 45,
        }}
      >
        {renderMenu()}
        <button
          type="button"
          aria-label="账号与设置"
          onClick={() => setMenuOpen((prev) => !prev)}
          style={{
            width: '36px',
            height: '36px',
            borderRadius: '9999px',
            border: `1px solid ${mistySkyTokens.dividerColor}`,
            backgroundColor: '#FFFFFF',
            color: mistySkyTokens.accentColor,
            boxShadow: '0 6px 18px rgba(51, 65, 85, 0.12)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '13px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {avatarChar || <User size={16} />}
        </button>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        padding: '10px',
        borderTop: `1px solid ${mistySkyTokens.dividerColor}`,
        backgroundColor: mistySkyTokens.leftPaneBg,
        flexShrink: 0,
      }}
    >
      {renderMenu()}

      <div
        style={{
          height: '48px',
          padding: '0 10px',
          borderRadius: '12px',
          backgroundColor: '#FFFFFF',
          border: `1px solid ${mistySkyTokens.dividerColor}`,
          boxShadow: '0 2px 8px rgba(51, 65, 85, 0.04)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <button
          type="button"
          aria-label={user ? user.username : '点击登录'}
          onClick={() => {
            if (!user) {
              setMenuOpen(false);
              onOpenAuth();
            } else {
              setMenuOpen((prev) => !prev);
            }
          }}
          style={{
            flex: 1,
            minWidth: 0,
            border: 'none',
            background: 'transparent',
            padding: 0,
            display: 'flex',
            alignItems: 'center',
            gap: '9px',
            cursor: 'pointer',
            textAlign: 'left',
          }}
        >
          <span
            style={{
              width: '28px',
              height: '28px',
              borderRadius: '9999px',
              backgroundColor: user ? mistySkyTokens.accentColor : mistySkyTokens.pillBg,
              color: user ? '#FFFFFF' : mistySkyTokens.accentColor,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '12px',
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            {avatarChar || <User size={14} />}
          </span>
          <span
            style={{
              fontSize: '13px',
              fontWeight: 600,
              color: user ? mistySkyTokens.textPrimary : MISTY_SKY_TEXT_SECONDARY,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {user ? user.username : '点击登录'}
          </span>
        </button>

        <button
          type="button"
          aria-label="设置"
          onClick={() => setMenuOpen((prev) => !prev)}
          style={{
            width: '28px',
            height: '28px',
            borderRadius: '8px',
            border: 'none',
            backgroundColor: menuOpen ? mistySkyTokens.pillBg : 'transparent',
            color: menuOpen ? mistySkyTokens.accentColor : MISTY_SKY_TEXT_MUTED,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <MoreHorizontal size={16} />
        </button>
      </div>
    </div>
  );
}
