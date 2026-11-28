---
name: memory
description: 查看、搜索、同步、遗忘、暂停或管理 agy-memory 的本机记忆。
---

平时由插件自动学习，不为记习惯运行命令，不说“我记住了”。
用户问记忆或其他窗口的近况时，直接读取最新 memory/global.md、pinned.md、recent.md 和当前工作区文件。
数据根目录：AGY_MEMORY_HOME；未设置时为用户主目录下 .gemini/agy-memory-data。

运行管理 CLI 时，先取得**当前这份 SKILL.md 的绝对路径**。
以 SKILL.md 所在目录为起点向上两级，定位插件根目录，拼出 scripts/memctl.mjs 的绝对路径。
例如 Node 路径表达式：path.resolve(path.dirname(skillAbsolutePath), '..', '..', 'scripts', 'memctl.mjs')。
执行 `node "<解析得到的绝对路径>" <子命令>`，**禁止**按当前工作区运行 `./scripts/memctl.mjs`。

支持 status、show [global|pinned|recent|workspace <path>]、search <query>、forget <query>、sync、pause、resume、history、rollback <commit-or-version>、export <目标目录>、import <md文件路径>、wipe --yes。
sync 会前台等待整理完成；忙锁时稍后重试。wipe 仅移动到数据根目录 trash/，请用户手动删除。
forget 保留历史提交；回滚仍遵守当前遗忘词，禁止借回滚重新引入已遗忘条目。
