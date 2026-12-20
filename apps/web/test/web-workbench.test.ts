import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MISTY_SKY_THEME_TOKENS } from '@paochi/contracts';

const webSrcRoot = resolve(import.meta.dirname, '../src');

const requiredFiles = [
  'main.tsx',
  'theme/misty-sky.ts',
  'shell/WorkbenchShell.tsx',
  'shell/AgentFloatingDrawer.tsx',
  'shell/BatchQueueDock.tsx',
  'cards/DirectApplyFeed.tsx',
  'cards/JobLibraryPanel.tsx',
  'cards/JobDetailPane.tsx',
  'cards/SettingsModal.tsx',
  'cards/AccountCard.tsx',
  'cards/AuthModal.tsx',
] as const;

describe('Web workbench TDD acceptance', () => {
  it('implements all required shell, theme, and card modules under apps/web/src', () => {
    const missing = requiredFiles.filter((relPath) => !existsSync(resolve(webSrcRoot, relPath)));
    expect(missing).toEqual([]);
  });

  it('uses Misty Sky theme tokens in theme/misty-sky.ts', () => {
    const themePath = resolve(webSrcRoot, 'theme/misty-sky.ts');
    expect(existsSync(themePath)).toBe(true);
    const source = readFileSync(themePath, 'utf8');
    expect(source).toContain(MISTY_SKY_THEME_TOKENS.canvasBg);
    expect(source).toContain(MISTY_SKY_THEME_TOKENS.leftPaneBg);
    expect(source).toContain(MISTY_SKY_THEME_TOKENS.detailPaneBg);
    expect(source).toContain(MISTY_SKY_THEME_TOKENS.accentColor);
    expect(source).toContain(MISTY_SKY_THEME_TOKENS.pillBg);
  });

  it('renders TopBar with 精选直投, 岗位库, 投递篮 and places AccountCard with 设置/登录 at bottom-left without standalone topbar AI button', () => {
    const shellPath = resolve(webSrcRoot, 'shell/WorkbenchShell.tsx');
    const settingsPath = resolve(webSrcRoot, 'cards/SettingsModal.tsx');
    const accountPath = resolve(webSrcRoot, 'cards/AccountCard.tsx');
    expect(existsSync(shellPath)).toBe(true);
    expect(existsSync(settingsPath)).toBe(true);
    expect(existsSync(accountPath)).toBe(true);

    const shellSource = readFileSync(shellPath, 'utf8');
    expect(shellSource).toContain('精选直投');
    expect(shellSource).toContain('岗位库');
    expect(shellSource).toContain('投递篮');
    expect(shellSource).toContain('AccountCard');
    expect(shellSource).not.toMatch(/\[AI\]|data-testid="topbar-ai-btn"/);

    const accountSource = readFileSync(accountPath, 'utf8');
    expect(accountSource).toContain('投递规则');
    expect(accountSource).toContain('AI 配置');
    expect(accountSource).toContain('记忆档案');

    const settingsSource = readFileSync(settingsPath, 'utf8');
    expect(settingsSource).toContain('投递规则');
    expect(settingsSource).toContain('AI 配置');
  });

  it('implements pure single-thread bottom Agent dock with send-to-expand, maximize, turn folding, anchor rail, and 对话/动态 switch', () => {
    const drawerPath = resolve(webSrcRoot, 'shell/AgentFloatingDrawer.tsx');
    expect(existsSync(drawerPath)).toBe(true);
    const source = readFileSync(drawerPath, 'utf8');
    expect(source).toContain('onDragOver');
    expect(source).toContain('onDrop');
    expect(source).toContain('200');
    expect(source).toContain('拉顶');
    expect(source).toContain('对话锚点轨');
    expect(source).toContain("activeView === 'activity'");
    expect(source).toContain('24h 值班密度');
    expect(source).not.toContain('onFocus={');

    const shellSource = readFileSync(resolve(webSrcRoot, 'shell/WorkbenchShell.tsx'), 'utf8');
    expect(shellSource).toContain("useState<AgentDockView>('chat')");
    expect(shellSource).toContain('巡航中');
    expect(shellSource).toContain('自动巡航');
    expect(shellSource).toContain('折叠侧栏');
  });

  it('implements BatchQueueDock with 批量直投, Agent 初筛, 不感兴趣, and 归档 actions', () => {
    const dockPath = resolve(webSrcRoot, 'shell/BatchQueueDock.tsx');
    expect(existsSync(dockPath)).toBe(true);
    const source = readFileSync(dockPath, 'utf8');
    expect(source).toContain('批量直投');
    expect(source).toContain('Agent 初筛');
    expect(source).toContain('不感兴趣');
    expect(source).toContain('归档');
  });

  it('enforces zero instructional filler copy across all web source files', () => {
    const forbiddenPhrases = ['拖拽至此分析', '松手即可', '你可以这样问', 'Tips:', '点击查看详情'];
    for (const relPath of requiredFiles) {
      const filePath = resolve(webSrcRoot, relPath);
      expect(existsSync(filePath)).toBe(true);
      const source = readFileSync(filePath, 'utf8');
      for (const phrase of forbiddenPhrases) {
        expect(source).not.toContain(phrase);
      }
    }
  });
});

it('uses task names in the duty list and preserves JD paragraphs', () => {
  const shell = readFileSync(resolve(webSrcRoot, 'shell/WorkbenchShell.tsx'), 'utf8');
  expect(shell).toContain('搜索岗位：');
  expect(shell).toContain('对话：');
  expect(shell).not.toMatch(/巡航搜岗|对话处理/);
  const detail = readFileSync(resolve(webSrcRoot, 'cards/JobDetailPane.tsx'), 'utf8');
  expect(detail).toContain('job.jdFull');
  expect(detail).toContain('renderHighlighted(line)');
});

it('implements 1+3 dual-agent settings cards and bottom composer dual pills with Codex + Magpie grouping', () => {
  const settings = readFileSync(resolve(webSrcRoot, 'cards/SettingsModal.tsx'), 'utf8');
  expect(settings).toContain('Agent 运行时选择');
  expect(settings).toContain('Codex 模型');
  expect(settings).toContain('Magpie 模型');
  expect(settings).toContain('刷新模型列表');
  expect(settings).toContain('应用 Codex 配置');

  const drawer = readFileSync(resolve(webSrcRoot, 'shell/AgentFloatingDrawer.tsx'), 'utf8');
  expect(drawer).toContain('选择 Agent');
  expect(drawer).toContain('选择模型');
  expect(drawer).toContain('筛选 Codex / Magpie 模型...');
  expect(drawer).toContain('Codex 模型');
  expect(drawer).toContain('Magpie 模型');
});

it('implements Plan 2 interview prep library with top 面试库 tab, 3-tab detail pane, flow-axis filter, heatmap, and 通关速练', () => {
  const shell = readFileSync(resolve(webSrcRoot, 'shell/WorkbenchShell.tsx'), 'utf8');
  expect(shell).toContain('面试库');
  expect(shell).toContain('InterviewBankPanel');

  const detail = readFileSync(resolve(webSrcRoot, 'cards/JobDetailPane.tsx'), 'utf8');
  expect(detail).toContain('岗位详情');
  expect(detail).toContain('面经');
  expect(detail).toContain('通关速练');

  const campaign = readFileSync(resolve(webSrcRoot, 'cards/InterviewCampaignPanel.tsx'), 'utf8');
  expect(campaign).toContain('查看面经');
  expect(campaign).toContain('展开热力分布');
  expect(campaign).toContain('高频考点 × 轮次热力矩阵');
  expect(campaign).toContain('面试流程轴');

  const flashcard = readFileSync(resolve(webSrcRoot, 'cards/InterviewFlashcardPanel.tsx'), 'utf8');
  expect(flashcard).toContain('翻面查看参考思路');
  expect(flashcard).toContain('不会');
  expect(flashcard).toContain('模糊');
  expect(flashcard).toContain('已掌握');

  const bank = readFileSync(resolve(webSrcRoot, 'cards/InterviewBankPanel.tsx'), 'utf8');
  expect(bank).toContain('搜索题干...');
  expect(bank).toContain('全部公司');
  expect(bank).toContain('全部轮次');
  expect(bank).toContain('掌握状态');
    expect(campaign).toContain('已完成检索，但暂无可用真题');
    expect(campaign).toContain('整理题库');
    expect(shell).toContain('setInterviewDiagnostics');
});
