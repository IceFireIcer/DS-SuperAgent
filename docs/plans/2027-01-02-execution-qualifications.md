# 外部引擎与 Code Mode 资格

对应 #628、#661、#662、#665 和 #667。核验版本为 DSH 0.3.0-rc.1，公开源码标签指向 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`。[固定版本](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1)

## 外部引擎

本地设置通过 `worker-engine-status` 读取当前平台、架构、公开包版本、服务注册和准入缺口。Claude Code 与 Codex 详情共用同一份结果，登录账号、模型覆盖和权限模式的实际值由原生应用或 Host 配置管理。公开插件管理器允许选择已安装的官方扩展包，提交前重新核对名称、版本和当前选择，提交后分别读回扩展包与 Host 注册状态。重启要求单独显示。[插件管理接口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/boot/plugin-manager/README.md)

| 能力 | Claude Code | Codex |
| --- | --- | --- |
| 一次执行 | 新建 SDK 查询 | 新建临时线程并执行一轮 |
| 结果与取消 | 激活实例的 childId、result 和 dispose | 激活实例的 childId、result 和 dispose |
| 工作授权 | 缺逐次工具清单、路径授权和剩余深度 | 缺逐次工具清单、路径授权和剩余深度 |
| 用量 | 父会话缺逐次计量与结算 | 父会话缺逐次计量与结算 |
| 独立 Worker | 缺顺序输入、问题归属、报告身份、持久停止、恢复和代次隔离 | 同左 |

启动目录仅用于选择工作位置。公开请求结构只声明可选的起始目录与模型、预设、输出和深度选项，两项官方提供器都拒绝深度约束。准入报告按这些能力逐项说明 #663、#664 和 #666 的阻塞。保存、选择以及执行时读取旧 Worker 配置都会复核引擎。#678 仍需两个真实引擎完成授权执行。[激活契约](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/subagent/subagent/src/types.ts) · [Claude Code](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/subagent/subagent-claude-code/README.md) · [Codex](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/subagent/subagent-codex/README.md)

## Code Mode

本地设置通过 `code-mode-status` 读取已保存的角色模型、Host 工具入口、文件策略、后端执行完整度、显式停用及预算余量。实例设置缺少当前对话与 Assignment 身份，因此会话资格显示为待核验。普通模型会话、Classic 和外部引擎缺少本产品核实过的独立执行授权。Main 与 Router 各自使用自身的受限工具。Worker 还须将每个操作绑定到工作、执行代次、批准、资源修订和用量记录。资格检查只读取公开描述，保留普通工具入口。

公开 `PtcToolRegistry` 支持作用域内工具绑定与 SDK 声明，`PtcRuntime.resolve/run` 支持结构化结果、超时、取消和文件策略。运行时的 `isolation` 描述执行载体，`sandbox.describe()` 只报告文件策略后端。Windows ACL 的完整度为 `partial`。即使后端报告 `full`，公开的 `SandboxExecutionPolicy` 也只约束文件写入范围，无法证明模型代码的读取、网络和进程能力受本次授权限制。Node 运行时的 `disableNodeApi` 仅限制接口表面。#668 需要可证明的逐任务隔离，#669 的开关与实际用量对照等待真实执行。 [工具注册表](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/core/tool-registry-ptc/README.md) · [PTC 请求](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/ptc-runtime/ptc-runtime/src/types.ts) · [Node 后端](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/ptc-runtime/ptc-runtime-node/README.md) · [沙箱边界](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/sandbox/sandbox/README.md#known-limitations-and-deferred-work)

## 验证范围

使用内存存储和受控服务运行 `external-delegation.test.mjs`、`code-mode.test.mjs`、角色设置和设置搜索用例。追加纠正、停止、迟到回执、重启和旧代次竞争使用 `same-turn-inputs.test.mjs` 与 `subagent-recovery.test.mjs` 中的原生 DSH 受控会话。外部引擎真实运行、实际计费和模型程序隔离仍待验证。
