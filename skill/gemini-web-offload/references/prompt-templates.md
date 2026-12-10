# Prompt Templates for Gemini Web Offload

Always include three elements in every offloaded prompt so Gemini Web executes
real local tools and returns a tight, Antigravity-friendly report:

1. **Explicit `@Gemination` invocation** + which tool category to use (`local_info`/`search_files`/`read_file`/`run_command` vs `cua-driver`).
2. **Scoped target paths** (never let Gemini Web scan an entire AOSP/BSP root).
3. **Strict compact output contract** (evidence-backed, file + line numbers, ≤ 120 lines).

---

## 1. Linux / Android BSP Driver Debugging (Read-Only Triage)

```text
请使用 @Gemination 工具在本地真实排查以下驱动问题（不要猜测，务必先调用工具取证；本轮只读排查，不要修改源码）：

- 目标项目根目录：<PROJECT_ROOT>（先调用 local_info 确认根目录可用）
- 限定排查子目录：<SUBDIR_1>, <SUBDIR_2>
- 问题现象：<SYMPTOMS_AND_REPRO>
- 相关线索/日志：<LOG_PATH_OR_ERROR_SNIPPET>

执行步骤：
1. 用 search_files 在限定子目录中定位关键符号、DTS 节点与驱动注册点；
2. 用 read_file 按需读取关键行号区间（每次 <=200 行）；
3. 如需设备/日志佐证，用一次复合 run_command 采集有界输出（如 adb/dmesg/sysfs，限制 <80 行）；
4. 如果需要执行任何可能失败的命令，直接回报真实输出，禁止编造。

输出要求（严格控制在 100 行以内，Markdown 格式）：
1. **根因结论**（附置信度与排除项）
2. **代码/日志证据**（精确到 文件路径:行号 与关键片段）
3. **最小修复方案**（给出具体修改点或 unified diff 草案，由我回到 Antigravity 审核后落地）
4. **验证命令**（修复后如何验证）
```

---

## 2. Large Log / Crash / Power Regression Triage

```text
请使用 @Gemination 的 search_files / read_file / run_command 工具分析本地日志（禁止编造内容，严禁整文件全量读取）：

- 日志路径：<LOG_FILE_PATH>
- 关注时间窗或关键词：<KEYWORDS_OR_TIMESTAMP>
- 排查目标：<GOAL>

请先统计关键错误分布，再按行号精准提取首次触发异常前后 30 行上下文，最后输出：
1. 异常时间线（最多 8 条）
2. 触发根因与关联模块/驱动
3. 需要进一步检查的源码文件列表（带搜索关键词）
```

---

## 3. Desktop GUI / Live Browser Task (`cua-driver`)

```text
请使用 @Gemination 桥接的 cua-driver 工具完成以下桌面/浏览器检查（先调用 health_report 确认状态，不要操作当前 Gemini 标签页或 Antigravity 窗口）：

- 目标应用/页面：<TARGET_APP_OR_URL>
- 任务要求：<TASK_STEPS>

优先使用无障碍树 / 浏览器状态工具（list_windows, get_accessibility_tree, get_browser_state）而非盲点像素坐标。
完成后返回精简结果摘要与关键观测数据。
```

---

## 4. Follow-Up When Audit Shows 0 Tool Calls (Anti-Hallucination Retry)

Send with `newChat: false` in the same thread:

```text
你上一条回复没有实际调用任何 @Gemination 本地工具（audit.jsonl 记录为 0 次调用）。
请立刻真实调用 @Gemination 的 local_info 和 <REQUIRED_TOOLS> 获取本机真实数据后，再重新给出基于真实工具输出的结论。
```
