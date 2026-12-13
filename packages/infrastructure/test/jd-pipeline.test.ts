import { describe, expect, it, vi } from 'vitest';
import { extractStructuredJd, refineJdWithModel } from '../src/jd-pipeline.js';

describe('JD Two-Stage Hybrid Pipeline', () => {
  it('slices single OPPO JD cleanly out of noisy nav + multi-job list text', () => {
    const rawOppoPage = `
首页
社会招聘
校园招聘
人在 OPPO
筛选
在招职位(87)
高级底层软件工程师（AI方向）-博士
2026-03-06 发布
深圳市
软件类
负责System for AI/AI as System相关预研和落地，岗位职责包括但不限于：
1、负责大模型驱动的系统优化AI智能体框架的实现、评估与优化；
2、参与深度学习模型、大语言模型的端侧推理部署优化落地。
任职要求：熟悉 C++、Python 与大模型推理框架。
高级AI研究员（内容生成推荐智能体）-博士
2026-03-06 发布
深圳市
负责多智能体协同推荐。
DOM rowSelector candidates: [{"rowSelector":".job__item"}]
    `;

    const res = extractStructuredJd(rawOppoPage, '高级底层软件工程师（AI方向）-博士');
    expect(res.isRealJob).toBe(true);
    expect(res.location).toBe('深圳');
    expect(res.tags).toContain('大模型');
    expect(res.formattedText).toContain('【岗位职责】');
    expect(res.formattedText).toContain('【任职要求】');
    expect(res.formattedText).not.toContain('首页');
    expect(res.formattedText).not.toContain('DOM rowSelector candidates');
    expect(res.formattedText).not.toContain('高级AI研究员');
  });

  it('rejects non-JD nav/solution pages like 百融智能 通信运营商', () => {
    const rawNonJob = `
校园招聘
声动
AI结果云
产品
解决方案
投资者关系
关于百融
联系我们
加入百融，成为AI原生新一代
校园招聘
网申
笔试
面试
    `;

    const res = extractStructuredJd(rawNonJob, '通信运营商');
    expect(res.isRealJob).toBe(false);
  });

  it('calls model.callModel in Stage 2 to strip noise and format line-broken responsibilities/requirements', async () => {
    const stage1 = extractStructuredJd(
      '算法实习生\n负责 AI Agent 研发。岗位职责：1、负责核心算法开发 2、支持技术平台。任职要求：熟悉 Python、LLM。',
      '算法实习生',
    );
    const callModel = vi.fn().mockResolvedValue({
      text: JSON.stringify({
        isRealJob: true,
        title: '算法实习生（AI Agent 方向）',
        summary: '负责新一代 AI Agent 核心算法研发与大模型微调。',
        location: '北京',
        salary: '6k-8k',
        tags: ['Python', 'LLM', 'AI Agent'],
        responsibilities: ['负责新一代 AI Agent 产品的算法开发与微调', '协助技术平台问题排查与实践沉淀'],
        requirements: ['计算机相关专业本科或硕士在读', '熟练掌握 Python 及深度学习框架'],
      }),
    });

    const refined = await refineJdWithModel(
      { callModel } as any,
      { title: '算法实习生', company: '北京云极', slicedText: stage1.formattedText, stage1 },
    );

    expect(callModel).toHaveBeenCalledTimes(1);
    expect(refined.isRealJob).toBe(true);
    expect(refined.location).toBe('北京');
    expect(refined.salary).toBe('6k-8k');
    expect(refined.formattedText).toContain('【岗位职责】\n1. 负责新一代 AI Agent');
    expect(refined.formattedText).toContain('2. 协助技术平台问题排查与实践沉淀');
    expect(refined.formattedText).toContain('【任职要求】\n1. 计算机相关专业本科或硕士在读');
  });
});
