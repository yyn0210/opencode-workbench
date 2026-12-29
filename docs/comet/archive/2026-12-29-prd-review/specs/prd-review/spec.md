# PRD 文档审查与修订

本能力定义对 `docs/PRD.md`（OpenCode Workbench 产品方案）进行深入审查并直接修订文档的完整行为；不产出单独的审核报告。

## Scenario: 版本与变更记录已更新

Given `docs/PRD.md` 原版本为 V0.1
When 完成审查并直接修订文档
Then `docs/PRD.md` 版本号更新为 V0.2，文末变更记录写清本次审查修订的主要事项
验收：A1

## Scenario: 审查发现的问题已修复或明确转为待确认

Given 已完成八个维度的审查
When 检查 `docs/PRD.md` 的修订结果
Then 发现的问题要么已在文档中直接修复，要么作为待确认问题明确写入 PRD 并说明需要用户决定什么；不存在未处理的严重或阻断问题
验收：A2

## Scenario: 全文编号、引用与口径一致

Given 修订后的 `docs/PRD.md`
When 核对功能编号（F1–F12）、决策编号（D1–D7）、章节互引、状态与文案口径
Then 前后一致，无自相矛盾或悬空引用
验收：A3

## Scenario: 关键需求可执行可验证

Given 修订后的 `docs/PRD.md`
When 检查 P0 验收标准、M0 通过判据、指标定义与风险缓解
Then P0 验收标准可判断是否完成；M0 具备明确通过/不通过判据；指标定义可计算或可判断；每项风险有对应验证或缓解动作
验收：A4

## Scenario: 不引入未证实事实

Given 修订后的 `docs/PRD.md`
When 检查接口与数据源相关表述
Then 未验证的接口/数据源继续标注为待验证或假设，并说明验证方式，不写成已证实结论
验收：A5

## Scenario: 无占位内容且中文通顺

Given 修订后的 `docs/PRD.md`
When 通读全文
Then 除明确列为待确认问题的内容外，不存在 TODO/TBD 等占位内容；中文表述通顺，术语统一
验收：A6
