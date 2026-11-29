# agy-memory（v0.2）

给 Google Antigravity 用的**轻量、全自动跨窗口记忆插件**。装好后不用管它，它会在日常对话里慢慢熟悉你的说话喜好和工作习惯，新开窗口自动带上，不用每次重头磨合。

---

## 它能实现什么功能？

1. **全自动记习惯（真·Codex 同款思路）**
   平时照常聊天干活就行，不用手动敲记录命令。每段对话停下来满 **3 分钟**（或连续聊满 **6 轮**），后台会自动调用你本机的 Codex 把长期有用的沟通习惯、工作偏好、踩过的坑提炼出来。
2. **一份总目录 + 按需翻旧账（同文件夹干几件事也不串台）**
   - 所有长期习惯和近期动态都收拢在**唯一一份总表** `memory_summary.md` 里，个人习惯和具体项目规矩彻底分家，严禁把某次任务细节混进全局偏好。
   - 哪怕你在同一个文件夹底下既写代码又记学习笔记，也会按不同主题分开列清日期和 `[已完成 / 进行中 / 计划]` 状态；新开窗口会优先把**当前文件夹**的动态置顶，同时也能看到其他文件夹的近期动向。
   - 平时看总表直接就能接上话（不拖慢响应）；只有当你追问很细的老细节时，AI 才会顺着目录去翻对应的历史归档文件（归档默认留存 **180 天**，且只要总表还在引用就永不误删）。
3. **明确要求秒级生效**
   只要你在对话里说了 `记住：...`（例如 `记住：以后回答先给结论`），不等 3 分钟，本轮结束 **1～2 秒内**立刻写入 `pinned.md`，马上新开窗口就能用；带“这个项目/本项目”则自动归入当前项目。
4. **轻量无感，用一年也不会越用越慢**
   纯 Node.js 内置模块实现（零第三方 npm 依赖），**0 常驻后台进程**（整理完立刻退出）。新开窗口只读 2 个小文件，耗时约 **0.07～0.08 秒**，对话中途不插话、不打断缓存；总表和注入字数都有硬封顶，不会随时间膨胀。
5. **纯本机存储 + 隐私保护**
   - 记忆全部以纯 Markdown 存在你本机 `~/.gemini/agy-memory-data/`，不留聊天原话；
   - 保存和总结前自动抹掉密钥、密码、手机号、身份证、邮箱及电脑用户名路径，遇到健康、住址、薪资、他人联系方式等敏感话题直接整条丢弃；
   - 支持 **`<private>...</private>` 局部隐身**（只挖掉一小段不想被记的话）和 **`#nomem` 整场无痕**。

---

## v0.2 相较 v0.1 更新了什么？（大白话版）

- **结构更轻、不串台**：从“零散好几个文件”升级成“唯一一份总目录 + 带可读主题名的归档文件”，同一个文件夹做几件不相关的事也能分得清清楚楚。
- **不怕被过时进度误导**：每条任务标清日期和 `[已完成 / 进行中 / 计划]`，后续自动把旧的 `[进行中]` 改成 `[已完成]`，并提醒 AI 改代码前先核实真实源文件。
- **老记忆留得更久**：归档从 30 天延长到 180 天，超过最近 5 个活跃日期的老事自动折进“较早历史索引”，几个月后聊老项目照样翻得出来。
- **支持局部隐身**：新增 `<private>...</private>`（或 `[nomem]...[/nomem]`），不用为了藏一句话就放弃整场对话的学习。
- **老用户自动无损搬家**：如果你之前装过 v0.1，直接重跑安装命令即可，旧的偏好、全局习惯和项目记录会自动迁进新总表，原件完整备份在 `memory/legacy-v0.1/` 里不会丢。

---

## 一键安装 / 升级

**前置条件**：电脑已安装 **Node.js ≥ 20** 和 Antigravity（推荐已安装并登录 OpenAI Codex 桌面版或 CLI；未安装或断网时自动降级为纯本地规则模式）。

### 方式一：复制一句话发给你的 Antigravity AI 自动安装或升级（最省事）

直接把下面整段话复制粘贴到 Antigravity 对话框发送即可（新装和从 v0.1 升级都是同一句）：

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

1. **第 1 步（写入一条明确习惯）**
   新开一个对话窗口（窗口 1），发一句：
   ```text
   记住：以后回答问题都用大白话，先给结论再分点解释
   ```
2. **第 2 步（验证跨窗口自动生效）**
   等 2 秒钟，**再新开一个窗口（窗口 2）**，不用提“记忆”两个字，直接问一个普通问题（比如 `讲讲 HTTP 和 HTTPS 的区别`）——如果它直接按“大白话 + 先给结论再分点”回答你（或者直接问 `你记得我有哪些习惯？` 能答出来），说明跨窗口注入已经通了。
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
| 某句话里有一小段私密内容不想被记 | 用 `<private>私密内容</private>` 包起来 |
| 整场私密对话都不想被记录 | 在任意一条消息里带上 `#nomem` |

你也可以随时用记事本直接打开 `~/.gemini/agy-memory-data/memory/` 文件夹下的 `memory_summary.md`、`pinned.md` 查看或手动删改。

---

## 常见问题

- **会影响我平时用 Codex 吗？**
  不会弄乱你的 Codex 会话列表（加了 `--ephemeral` 无痕参数），不会弹窗，也不会读取或污染 Codex 自己的记忆；后台强制用最低推理档位（`low`）且每天最多调用 30 次封顶，几乎不占额度。
- **断网或 Codex 不可用怎么办？**
  遇到网络抖动会自动临时切到本地规则顶替（首次冷却 5 分钟），网络恢复后下一次会自动切回 Codex，无需手动切换。
- **想完全离线不走网络可以吗？**
  打开 `~/.gemini/agy-memory-data/config.json`，把 `"backend": "codex"` 改成 `"backend": "local"` 即可 100% 纯本机运行（也可在 ChatGPT 设置中关闭“用于改进模型”）。

---

## 命令行工具与开发自测（可选）

```bash
# 环境体检
node ~/.gemini/config/plugins/agy-memory/scripts/install.mjs doctor

# 查看状态 / 查看总表 / 查看某项目路由 / 强制同步 / 历史与回滚 / 清空移入回收目录
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs status
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs show
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs show workspace "<工作区路径>"
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs sync
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs history
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs rollback <版本号>
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs wipe --yes

# 仓库内运行离线测试套件与钩子耗时基准
node --test
node scripts/bench-hooks.mjs
```

MIT License
