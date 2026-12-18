> Load when: 当前阶段是 `package`，需要生成两平台版本化产物、校验和、发布清单并完成交接。
> Reads: 当前任务书、`artifacts/verification.json`、`artifacts/quality-report.json`、`verifier/report.json`、`handoffs/verify.json`、目标契约 release 要求。
> Produces: 工作区两平台产物、`artifacts/release-manifest.json`、`handoffs/package.json`；全部 13 个验证命令通过，运行到 done。

# 发布打包与交接

## 必须交付
- 两个平台（Windows、Arch Linux）的版本化产物；每个产物在发布清单中有 `artifact`（工作区内相对路径）、`sha256`、`verification` 命令 ID、`status=passed`。
- 发布清单 `artifacts/release-manifest.json`：字段见模板（name、version、platforms、docs、license、changelog）。
- 文档路径实际存在（至少用户指南、平台安装、架构、开发者指南、变更记录）；LICENSE 与 CHANGELOG 文件存在且非空。
- 可复现构建脚本与构建步骤说明；不含密钥、临时缓存、个人数据、调试日志。
- 可回滚说明：保留上一版本包、重新安装并保留数据/运行目录。

## 做法
1. 实现/运行 `build_release` 与 `full_tests` 引用的脚本（定义在冻结的 verification.json 中）；构建/打包应实际产出两平台产物，而不是只写说明。package gate 会重新运行全部 13 个验证命令。
2. 生成 `artifacts/release-manifest.json`，按实际产物计算 sha256（可用 sha256 工具/脚本）。gate 会重新计算并核对文件存在与哈希。
3. 检查许可证、CHANGELOG、文档、构建脚本、可复现性；清除不应发布的缓存/秘密/临时数据。
4. 写 `handoffs/package.json`，运行 gate。
5. gate 通过后运行进入 done；最终产物在工作区（`workspace`）内，发布清单位于 `<run>/artifacts/release-manifest.json`。向用户报告产物位置、验证证据、已知限制与回滚方式。

## 完成判定
- 全部 13 个验证命令（包含 `full_tests` 与 `build_release`）退出 0；
- release manifest 两平台齐全，产物存在且 sha256 匹配；
- 文档、许可证、变更记录存在；
- verify 报告有效；
- 无未关闭 P0/P1。

## 失败时
按 `modules/95-repair.md` 修复；如果缺少某平台真实产物，运行保持失败/阻塞，不要伪造清单或哈希。不要删除平台要求。

## 完成后
运行已进入 done。保留 `workspace`、`artifacts/`、`evidence/`、`verifier/` 供审计；不要清理验证证据。
