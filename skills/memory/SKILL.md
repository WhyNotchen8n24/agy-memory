---
name: memory
description: 查看、搜索、同步、遗忘、暂停或管理 agy-memory 的本机记忆。
---

平时由插件自动学习，不为记习惯运行命令，不说“我记住了”。
用户问记忆或其他窗口近况时，读取最新 memory/memory_summary.md 和 memory/pinned.md。
总表固定五节：用户画像与偏好、通用经验与禁忌、近期任务与项目路由、较早历史索引、待验证。
记忆是历史背景；回答涉及当前实现、配置或进度时，先核实实际文件。
仅在某条路由的细节会改变回答时，按需读取数据根目录下对应 rollouts/*.md；不要预读全部归档。
数据根目录：AGY_MEMORY_HOME；未设置时为用户主目录下 .gemini/agy-memory-data。
注入头提供归档目录的绝对路径，rollouts/ 后的文件名相对该目录定位，可直接供 read_file 读取。

运行管理 CLI 时，先取得**当前这份 SKILL.md 的绝对路径**。
以 SKILL.md 所在目录为起点向上两级，定位插件根目录，拼出 scripts/memctl.mjs 的绝对路径。
例如 Node 路径表达式：path.resolve(path.dirname(skillAbsolutePath), '..', '..', 'scripts', 'memctl.mjs')。
执行 `node "<解析得到的绝对路径>" <子命令>`，**禁止**按当前工作区运行 `./scripts/memctl.mjs`。

支持 status、show [summary|global|pinned|recent|workspace <path>]、search <query>、forget <query>、sync、pause、resume、history、rollback <commit-or-version>、export <目标目录>、import <md文件路径>、wipe --yes。
show 默认 summary，global 为兼容别名；recent 输出近期路由；workspace 输出指定工作区近期路由和较早索引。
sync 前台等待整理完成；忙锁时稍后重试。wipe 移动到数据根目录 trash/，请用户手动删除。
forget 过滤总表、偏好、活跃归档并保留历史提交；回滚仍遵守当前遗忘词，且剥离已不存在的归档引用。
局部隐私用 <private>...</private> 或 [nomem]...[/nomem]，整场会话无痕用 #nomem。
