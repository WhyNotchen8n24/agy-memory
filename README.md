# agy-memory

给 Google Antigravity 用的**轻量、全自动跨窗口记忆插件**。装好后不用管它，它会在日常对话里慢慢熟悉你的说话喜好和工作习惯，新开窗口自动带上，不用每次重头磨合。

---

## 它能实现什么功能？

1. **全自动记习惯（像 Codex 一样）**
   平时照常聊天干活就行，不用手动敲记录命令。每段对话停下来满 **3 分钟**（或者连续聊满 **6 轮**），后台会自动调用你本机的 Codex 把长期有用的沟通习惯、工作偏好、踩过的坑提炼出来。
2. **单一导航 + 按需归档**
   - `memory/memory_summary.md` 是唯一总表，固定五节区分通用偏好、经验禁忌、近期任务路由、较早索引与待验证；明确口令写入 `pinned.md`。
   - 同一工作区的不同任务独立列出，分别指向带可读主题名的 `rollouts/*.md`；新窗口优先看到当前工作区，也能了解其他窗口近况。
   - 近期路由保留最近 5 个记录日期，更早任务转入历史索引。需要细节时才读取对应归档，涉及当前实现或进度时先核实实际文件。
3. **明确要求秒级生效**
   只要你在对话里说了 `记住：...`（例如 `记住：以后回答先给结论`），不等 3 分钟，本轮结束 **1～2 秒内**立刻写进记忆，马上开新窗口就能用。
4. **轻量无感，越用也不会越慢**
   纯 Node.js 内置模块实现（零第三方 npm 依赖），**0 常驻后台进程**（整理完立刻退出）。新开窗口加载记忆只需约 **0.07 秒**，对话中途不插话、不打断缓存；所有记忆文件都有字数和条数硬封顶，用一年和第一天一样快。
5. **本地存储 + 三道隐私过滤**
   记忆全部以纯 Markdown 存在你本机 `~/.gemini/agy-memory-data/`，不留聊天原话；支持 `<private>...</private>` 和 `[nomem]...[/nomem]` 局部隐私标签；保存和总结前自动抹掉密钥、密码、手机号、身份证、邮箱及电脑用户名路径，遇到健康、住址、薪资、他人联系方式等敏感话题直接整条丢弃。

---

## 一键安装

**前置条件**：电脑已安装 **Node.js ≥ 20** 和 Antigravity（推荐已安装并登录 OpenAI Codex 桌面版或 CLI；若未安装或断网，插件会自动降级为纯本地规则模式）。

### 方式一：复制一句话发给你的 Antigravity AI 自动安装（最省事）

直接把下面整段话复制粘贴到 Antigravity 对话框发送即可：

```text
请将 https://github.com/WhyNotchen8n24/agy-memory.git 克隆到临时目录，运行其中的 node scripts/install.mjs install 完成 agy-memory 插件全局安装并查看 doctor 自检结果，最后给我打开插件页面的链接。
```

### 方式二：终端手动安装

```bash
git clone https://github.com/WhyNotchen8n24/agy-memory.git
cd agy-memory
node scripts/install.mjs install
```

安装完成后，Antigravity 会自动发现并启用插件，**新开对话窗口立即生效**。在对话中打开 `[AGY Memory](customization://agy-memory)` 即可查看插件页、随时开关或卸载。

---

## 怎么测试有没有安装成功？（30 秒验货）

装好后按下面三步试一下就知道了：

1. **第 1 步（写入一条明确习惯）**
   新开一个对话窗口（窗口 1），发一句：
   ```text
   记住：以后回答问题都用大白话，先给结论再分点解释
   ```
2. **第 2 步（验证跨窗口自动生效）**
   等 2 秒钟，**再新开一个窗口（窗口 2）**，不用提“记忆”两个字，直接问一个普通问题（比如 `讲讲 HTTP 和 HTTPS 的区别`）——如果它直接按“大白话 + 先给结论再分点”回答你（或者你直接问 `你记得我有哪些习惯？` 能答出来），说明跨窗口注入已经通了。
3. **第 3 步（验证 Codex 后台自动提炼）**
   正常聊几轮工作内容后停下等 3 分钟，或者直接在对话里对 AI 说：
   ```text
   同步一下记忆，然后看看现在的记忆状态
   ```
   看到状态里 `"backend": "codex"` 且 `VERSION` 数字增加，就说明后台自动提炼和合并也完全跑通了。

---

## 平时怎么用？（常用大白话口令）

平时**完全不用管它**，只有在下面几种情况时直接跟 AI 说大白话就行：

| 你想做的事 | 直接在对话框里跟 AI 说的话 |
| --- | --- |
| 两个窗口同时开着，想让旧窗口立刻读到另一窗口刚聊的事 | `先同步一下记忆，再读一下最新的记忆` |
| 看看目前记住了什么 | `你记得我哪些习惯？` |
| 删掉某条不想要的记忆（并防止以后再记） | `忘掉关于 XX 的记忆` |
| 临时不让它学习 / 恢复学习 | `暂停记忆学习` / `恢复记忆学习` |
| 某段私密对话不想被记录 | 在该对话的任意一条消息里带上 `#nomem` |

你也可以随时用记事本直接打开 `~/.gemini/agy-memory-data/memory/` 文件夹下的 `memory_summary.md`、`pinned.md` 查看或手动删改。

---

## 常见问题与隐私说明

- **会影响我平时用 Codex 吗？**
  不会弄乱你的 Codex 会话列表（加了 `--ephemeral` 无痕参数），不会弹窗，也不会读取或污染 Codex 自己的记忆；后台强制用最低推理档位（`low`）且每天最多调用 30 次封顶，几乎不占额度。
- **断网或 Codex 不可用怎么办？**
  遇到网络抖动会自动临时切到本地规则顶替（首次冷却 5 分钟），网络恢复后下一次会自动切回 Codex，无需手动操作。
- **想完全离线不走网络可以吗？**
  打开 `~/.gemini/agy-memory-data/config.json`，把 `"backend": "codex"` 改成 `"backend": "local"` 即可 100% 纯本机运行（也可在 ChatGPT 设置中关闭“用于改进模型”）。

---

## 命令行工具与开发自测（可选）

```bash
# 环境体检
node ~/.gemini/config/plugins/agy-memory/scripts/install.mjs doctor

# 查看状态 / 强制同步 / 查看历史 / 版本回滚 / 清空移入回收目录
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs status
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs sync
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs history
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs rollback <版本号>
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs wipe --yes

# 仓库内运行离线测试套件与钩子耗时基准
node --test
node scripts/bench-hooks.mjs
```

升级至 v0.2 时，旧 `global.md`、`recent.md`、`workspaces/*.md` 会自动迁入总表和项目归档，原件改名保存在 `memory/legacy-v0.1/`，迁移可重复执行。归档默认保留 180 天，总表仍引用的文件持续保留。

局部隐私示例：`记住：以后回复先给结论 <private>这段机密不会进入记忆</private>`。标签大小写不敏感，可跨行；未闭合时屏蔽至文本末尾。整会话无痕仍使用 `#nomem`。

管理 CLI 的 `show` 默认显示总表，`show global` 是兼容别名，`show recent` 只显示近期路由，`show workspace <path>` 显示该工作区的近期与较早索引；`export` 同时导出总表、偏好、遗忘词和归档。

主要默认配置：`injectBudgetChars: 6500`、`summaryMaxChars: 8000`、`rolloutRetentionDays: 180`；`recentMaxItems: 5` 表示近期保留的记录日期数。旧 `globalMaxChars` / `workspaceMaxChars` 配置可继续存在，v0.2 使用 `summaryMaxChars`。

MIT License
