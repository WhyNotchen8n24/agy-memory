# agy-memory

Antigravity 的轻量全自动跨窗口记忆插件（Node.js ≥ 20，纯 ESM，零第三方 npm 依赖，零常驻进程）。

SessionStart 注入明确偏好、全局习惯、当前项目记忆和近期动态；Stop 只追加轻量事件并按需拉起低优先级短命 worker。默认会话空闲 3 分钟或新增 6 条用户消息自动提炼合并，明确口令（如 `记住：...`）1–2 秒快速落盘。

## 快速安装

### 方式一：直接发给 Antigravity AI 自动安装（推荐）

- **通过 GitHub 仓库链接安装**（整句复制发给 Antigravity）：
  ```text
  请将 https://github.com/WhyNotchen8n24/agy-memory.git 克隆到临时目录，运行其中的 node scripts/install.mjs install 完成 agy-memory 插件全局安装并查看 doctor 自检结果，最后给我打开插件页面的链接。
  ```
- **通过本地文件夹 / 解压包安装**（解压后把 `<解压目录路径>` 换成实际路径，整句复制发给 Antigravity）：
  ```text
  请进入 <解压目录路径> 运行 node scripts/install.mjs install 完成 agy-memory 插件全局安装并查看 doctor 自检结果，最后给我打开插件页面的链接。
  ```

### 方式二：终端手动一行安装

```bash
node scripts/install.mjs install
```

安装到 `~/.gemini/config/plugins/agy-memory` 后，Antigravity 会自动发现并启用，**新开对话窗口即可生效**（无需手动改 `config.json`）。在对话中点击 `[AGY Memory](customization://agy-memory)` 可随时开关或卸载。

## 日常管理命令

运行前设置 `AGY_MEMORY_HOME` 可指定数据目录；否则使用主目录的 `.gemini/agy-memory-data`。首次执行自动生成 config.json。PLUGIN_DATA 不参与解析。
开发及验收时，AGY_MEMORY_HOME 必须指向本项目内的临时目录。本次测试与缓存均位于 `.runtime/`，可手动清理。

管理命令使用插件内 scripts/memctl.mjs 的**绝对路径**：

```text
node "<插件绝对路径>/scripts/memctl.mjs" status
node "<插件绝对路径>/scripts/memctl.mjs" show recent
node "<插件绝对路径>/scripts/memctl.mjs" show workspace "<工作区路径>"
node "<插件绝对路径>/scripts/memctl.mjs" search 工具
node "<插件绝对路径>/scripts/memctl.mjs" forget 某工具
node "<插件绝对路径>/scripts/memctl.mjs" sync
node "<插件绝对路径>/scripts/memctl.mjs" pause
node "<插件绝对路径>/scripts/memctl.mjs" resume
node "<插件绝对路径>/scripts/memctl.mjs" history
node "<插件绝对路径>/scripts/memctl.mjs" rollback 2
node "<插件绝对路径>/scripts/memctl.mjs" import "<外部.md>"
node "<插件绝对路径>/scripts/memctl.mjs" export "<目标目录>"
node "<插件绝对路径>/scripts/memctl.mjs" wipe --yes
```

sync 前台强制整理；已有 worker 时稍后重试。写管理操作共用 worker 锁，防止覆盖。wipe 将 memory、rollouts、state 改名移到 trash 时间戳目录，提示手动删除。git 可用时每次变更产生带 VERSION 的提交；回滚写为新提交，且保留遗忘黑名单。git 不可用时使用覆盖前的一份 .bak。

## 隐私与数据说明

- 收集：仅钩子指定 transcriptPath 的用户输入和可见回复，用于概括沟通/工作偏好、项目知识、近期摘要；忽略工具输出、系统消息、思考内容、工具参数和插件注入。只保存提炼后的条目，不复制整段对话或引用原话。
- 存储：全部位于 MEM_HOME。路径索引用带 `b64:` 前缀的可逆编码保存，避免文本索引暴露用户名路径；这是编码，不是加密。工作区外发标识只用 slug，原始索引不传给 Codex。日志只含时间与事件码。
- 脱敏：密钥、令牌、证件、电话、银行卡、邮箱、URL 凭据和身份路径；健康、宗教、政治立场、性取向、民族、犯罪、住址、薪资账户、他人联系方式整条过滤。词表在 lib/sensitive-words.mjs，可本地调整。自动识别采用规则，建议用无痕和排除范围控制私密任务。
- 外发：默认 backend 为 codex，唯一通道是用户已登录的本机 Codex CLI，传入脱敏最小化片段、使用 ephemeral、禁用 MCP 与通知。模型返回值通过 stdout 在内存校验，避免未经检查的内容先写临时文件。可在 ChatGPT 设置中关闭“用于改进模型”；实际数据政策以账户与服务条款为准。
- 离线：将 config.json 的 backend 改为 local，完全本机运行；Codex 不可用、退避或超过每日 30 次自动降级 local。mock 仅供验收，可用 AGY_MEMORY_MOCK_FILE 指向固定 JSON 输出。
- 保留：rollout 保留 30 天，worker 完工时逐文件清理。近期动态默认保留 5 条；全局与项目记忆持续保留直到遗忘/清空。git 历史和 .bak、trash 也保留旧内容，forget 不改写历史；彻底移除时 wipe 后手动删除 trash。无痕标记不会追溯擦除过去已生成的 git 历史。
- 控制：pause/resume 暂停/恢复学习（仍注入已有记忆）；会话任一用户输入含 `#nomem` 则整会话跳过。excludeWorkspaces 可配置绝对路径前缀，按路径边界匹配；该本地配置由用户主动填写。forget 过滤当前条目和活跃 rollout，并将词加入后续合并黑名单。
- 非 Windows 新建目录权限 0700、文件 0600。测试不联网、不启动真实 Codex，所有测试数据均放在项目内 `.runtime/` 并保留供审核。

## 验证

```text
node --test
node scripts/bench-hooks.mjs
```

完整输出、规格取舍和限制见 REVIEW_NOTES.md。MIT 许可。
