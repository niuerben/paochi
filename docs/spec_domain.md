# 模块规范：domain 业务领域包 (Career Domain) (spec_domain.md)

## 1. 模块定位与职责
* **物理位置**：`packages/domain/`
* **定位**：全系统的**层1核心 Career Domain（求职业务领域）**，承载纯粹的求职业务逻辑与状态转移规则。
* **依赖原则**：仅依赖 `@paochi/contracts`，**严禁引入任何 IO 库（如 SQLite、网络、文件系统、HTTP 框架等）**，保证全套单测在内存中毫秒级执行。

---

## 2. 内部模块划分与职责

```text
packages/domain/
├── src/
│   ├── profile/          # 职业画像领域模型：事实依据(Fact)、能力、软偏好、硬性约束判定
│   ├── opportunity/      # 机会模型：多维匹配度打分算子、状态流转 (NEW➔PREPARING➔ARCHIVED)
│   ├── preparation/      # 投递前置准备：材料版本流转与缺项校验
│   ├── offer/            # 录用意向模型：薪资折算、工作制比对、决策状态 (UNDECIDED➔ACCEPTED/DECLINED)
│   ├── notification/     # 通知策略模型：免打扰时区核算 (quietStart/quietEnd)、优先级过滤
│   └── common.ts         # 领域公共辅助工具函数
└── test/                 # 纯内存状态机与领域规则单测
```

---

## 3. 核心领域逻辑与不变式 (Invariants)

1. **机会生命周期状态机**：
   * 状态流转规则：`DISCOVERED` ➔ `PREPARING` ➔ `APPLIED` ➔ `ARCHIVED`。
   * 状态变更必须是确定的、单向幂等的，并附带有效事件触发。
2. **证据链完备性原则**：
   * 任何在画像中生效的条目，若标为确凿事实（`fact`），必须包含至少一个未撤销的 `evidenceId`。
3. **Offer 决策确定性**：
   * 薪资解析须区分已知数值与区间，截止期核算强制转换为 UTC 判定是否逾期。
