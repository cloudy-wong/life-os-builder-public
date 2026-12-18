# tests

- `node checks/verify_delivery.mjs`：交付结构、manifest 哈希、行数、依赖、链接、命令引用、目标契约与工作包、秘密模式扫描。
- `node checks/selftest.mjs`：控制器行为测试。测试夹具在运行时生成到系统临时目录（避免提交特定机器路径/密钥），覆盖：
  - init/status/next 与渐进上下文、预算与日志隔离；
  - state 篡改、锁、幂等 init、非空目录；
  - architecture gate 成功/失败、缺失产物/命令、handoff 超限、命令超时、verification 冻结；
  - replan 限制、upgrade schema 0 迁移与更新 schema 拒绝；
  - 安装/覆盖升级/卸载与 runs 数据保留；
  - 完整 9 阶段流程、独立验证（错误 nonce/相同上下文/P0/缺检查/fail/pass）、metrics、doctor。
- `tests/fixtures/`：静态夹具（例如缺检查的 verifier 报告）。`selftest` 会填入运行时 nonce。
- `node checks/acceptance.mjs`：从干净副本运行检查、构建 ZIP、解压再校验、安装/卸载与 doctor。

注意：测试不应写入交付包或依赖本机绝对路径；若失败，脚本会保留临时目录并打印路径。
