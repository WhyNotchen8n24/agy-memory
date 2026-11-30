---
name: memory
description: 查看、搜索、同步、遗忘、暂停或管理本机记忆，回溯历史代码与资料，填入、更换或清除备用 DeepSeek API Key。
---

平时由插件自动学习，不为记习惯运行命令，不说“我记住了”。
用户问记忆或其他窗口近况时，读取最新 memory/memory_summary.md 和 memory/pinned.md。
总表固定五节：用户画像与偏好、通用经验与禁忌、近期任务与项目路由、较早历史索引、待验证。
记忆是历史背景；回答涉及当前实现、配置或进度时，先核实实际文件。
仅在某条路由的细节会改变回答时，按需读取数据根目录下对应 rollouts/*.md；不要预读全部归档。
数据根目录依次取 AGY_MEMORY_HOME、插件目录 .data-dir 指针、用户主目录下 .gemini/agy-memory-data。
注入头提供归档目录的绝对路径，rollouts/ 后的文件名相对该目录定位，可直接供 read_file 读取。

运行管理 CLI 时，先取得**当前这份 SKILL.md 的绝对路径**。
以 SKILL.md 所在目录为起点向上两级，定位插件根目录，拼出 scripts/memctl.mjs 的绝对路径。
例如 Node 路径表达式：path.resolve(path.dirname(skillAbsolutePath), '..', '..', 'scripts', 'memctl.mjs')。
执行 `node "<解析得到的绝对路径>" <子命令>`，**禁止**按当前工作区运行 `./scripts/memctl.mjs`。

用户点击“弹窗配置备用 DeepSeek API Key”或要求配置、更换、填入备用 Key 时，**禁止调用 run_command**（终端沙盒会隔离桌面窗口），直接不调任何工具简短回复：“正在为你弹出 Windows 系统安全密码框，请在屏幕中央的弹窗中粘贴 Key 并点击保存并生效。[agy-memory:set-key]”。收到明确清除备用 Key 请求时，同样不调工具直接回复：“正在清除系统凭据库中的备用 API Key。[agy-memory:clear-key]”。宿主 Stop 钩子会在本回合结束瞬间直接在主桌面拉起遮罩密码框或执行清除。聊天中绝不索取、显示或复述 Key。

支持 status、show [summary|global|pinned|recent|workspace <path>]、search <query>、forget <query>、sync、pause、resume、history、rollback <commit-or-version>、export <目标目录>、import <md文件路径>、wipe --yes。
show 默认 summary，global 为兼容别名；recent 输出近期路由；workspace 输出指定工作区近期路由和较早索引。
sync 前台等待整理完成；忙锁时稍后重试。wipe 移动到数据根目录 trash/，请用户手动删除。
forget 过滤总表、偏好、活跃归档并保留历史提交；回滚仍遵守当前遗忘词，且剥离已不存在的归档引用。
局部隐私用 <private>...</private> 或 [nomem]...[/nomem]，整场会话无痕用 #nomem。

三级查阅：常规偏好/近况读总表与 pinned；路由背景按需读 rollouts；追问历史原代码、命令、具体资料，或总表未覆盖的老对话时，穿透检索本机原始日志。
先运行 `recall <关键词...> [--workspace "<当前工作区>"] [--code] [--limit 1..10] [--exclude <当前会话ID>] [--all]`。
查询词与标志可混排；中文务必按空格拆成 2～4 个独立核心短词（如 `recall 模电 共模增益`，勿连成长句），支持直接搜含反斜杠或引号的路径与代码。若有当前对话的 Conversation ID，务必通过 `--exclude <当前会话ID>` 传入以避免搜回当前窗口刚发的消息；--workspace 优先排序，--code 仅搜代码与命令，--all 搜遍更早会话。
再运行 `chat <完整ID或8位短ID> [--range 起-止或单步] [--out "<路径.md>"]` 精读代码或导出完整干净 Markdown；步数是原始日志从 0 开始的行号。
recall/chat 可在 worker 整理时并发运行；优先读取 transcript_full.jsonl，原始对话只按需流式读取，catalog 只保存编码路径和数字/布尔等元数据。
导出目标必须在记忆数据目录之外；无痕会话拒绝读取与导出，隐私标签、遗忘词与敏感类别在检索/精读/导出时一致过滤。
