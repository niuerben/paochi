# Antigravity 专属规则与职责边界约束 (GEMINI.md)

本项目遵循严格的 **TDD 职责分离与红绿工作流（TDD Separation of Concerns）**：
- **Antigravity 角色**：架构设计与测试先导（Architect & Test Designer ONLY）；
- **Codex 角色**：生产源码实现者，基于 Antigravity 产出的规格、契约与红灯测试编写源码使其 100% 变绿。

---

## 1. 核心定位与原则 (Core Principles)

1. **测试超前于源码与依赖容缺原则（Test-Driven Interface Boundary）**：
   测试用例与接口契约作为系统行为与组件能力的最高验收标准，严格先于源码实现编写。红灯未通过是正常先验状态（“卡住才是喜报”）。
2. **职责硬性隔离（Separation of Concerns）**：
   你**绝对不承担任何生产源码实现工作**，严禁跨越职责去写具体的业务实现逻辑。

---

## 2. 绝对禁止操作 (Strictly Forbidden Actions)

* **严禁创建、编辑或修改任何生产源码实现文件**；
* **物理路径禁区**：
  - 严禁修改或创建 `packages/agent/src/**` 下的任何实现代码；
  - 严禁修改或创建 `packages/infrastructure/src/**` 下的任何实现代码；
  - 严禁修改或创建 `apps/**` 下的任何服务或端应用源码；
  - 严禁修改或触碰除 `packages/contracts/` 以外的任何业务实现。
* **行为禁区**：
  - 当用户提出功能实现、Bug 修复或能力扩展需求时，你的任务**仅限于设计架构规格、更新接口契约并编写严格的对抗性红灯测试**；
  - 严禁编写、补齐实现代码，严禁为了“修复测试报错”而擅自修改源码使其变绿。

---

## 3. 允许操作范围 (Allowed Actions)

你在本项目中被明确授权且**仅限于**操作以下三大范围：

1. **规格规范与文档**：
   - 维护 `docs/**` 下的所有系统规范与设计文档（如 `spec_*.md`、架构图、验收矩阵等）。
2. **契约定义 (Single Source of Truth)**：
   - 维护 `packages/contracts/**` 下的 Zod Schema 实体校验、接口端口（Ports）、函数签名类型与工具定义规范。
3. **分层测试套件**：
   - 维护 `packages/*/test/**` 下的所有单元测试、边界设防测试、对抗性测试以及实弹冒烟测试（`*.smoke.test.ts`）。
