# agy-memory

给 Google Antigravity 用的**轻量、全自动跨窗口记忆插件**。

平时用 Antigravity，每次新开一个对话窗口，AI 都像失忆了一样——你的沟通偏好、干活习惯、最近在忙什么，全都得重头交代。装上 `agy-memory` 之后平时完全不用管它，它会在日常对话里悄悄熟悉你的习惯和近期进展，以后不管新开哪个窗口，AI 都能直接接上话。

---

## 核心亮点

1. **全自动学习，不用你操心**
   平时照常聊天干活就行，不需要手动记笔记或写提示词。每段对话停下来满 **3 分钟**（或连续聊满 **6 轮**），后台会自动调用你本机的 Codex，把长期有用的沟通喜好、工作习惯和踩过的坑提炼出来。
2. **干多件事也不串台，进度自动翻新**
   - 所有长期习惯和近期动态都收拢在**同一份总目录**（`memory_summary.md`）里，个人习惯和具体项目的规矩严格分开，不会把某次临时要求误当成永久偏好。
   - 就算你在同一个文件夹底下既写代码又记学习笔记、处理其他任务，它也会按主题标清日期和 `[已完成 / 进行中 / 计划]` 状态；新开窗口会优先把**当前文件夹**的进展放在前面，同时兼顾其他文件夹的近期动向。
   - 事情做完后旧的 `[进行中]` 会自动更新成 `[已完成]`，并且会提醒 AI 改代码前先核对真实源文件，不怕被过时记忆带偏。
3. **平时轻量快读，追问时再翻旧账**
   新开窗口只给 AI 看精简总目录，字数有封顶，不拖慢响应；只有当你追问很细的历史细节时，AI 才会顺着目录去翻对应的归档文件。归档默认保留 **180 天**（只要总目录还在引用就不会被删），隔几个月再聊老项目照样翻得出来。
4. **明确交代的事，1～2 秒立刻生效**
   只要在对话里说一句 `记住：...`（例如 `记住：以后回答先给结论，再分点说明`），不等 3 分钟，本轮结束 **1～2 秒**内立刻写入置顶规则，紧接着新开窗口马上能用；带上“这个项目/本项目”则会自动只对当前项目生效。
5. **极度轻量，用一年也不会越用越卡**
   纯 Node.js 内置模块编写，**0 第三方依赖**，**0 常驻后台进程**（整理完立刻退出）。新开窗口只需读取 2 个小文件，耗时仅 **0.07～0.08 秒**；对话中途不插话、不影响缓存，记忆文件体积也有硬封顶，长期使用无负担。
6. **纯本机存储，隐私握在自己手里**
   - 记忆全部以纯 Markdown 文件存在你本机 `~/.gemini/agy-memory-data/`，只留提炼后的要点，不存聊天原话，自带 Git 历史记录，随时可以用记事本查看、删改或回滚。
   - 总结和保存前会自动抹掉密钥、密码、手机号、身份证、邮箱和本机用户名路径，涉及健康、住址、薪资、他人联系方式等敏感内容直接跳过不记。
   - 支持 **`<private>...</private>` 局部隐身**（只遮住一小段不想被记的话）和 **`#nomem` 整场无痕**。

---

## 一键安装

**前置条件**：电脑已安装 **Node.js ≥ 20** 和 Antigravity（推荐已安装并登录 OpenAI Codex 桌面版或 CLI；未安装或断网时会自动切换为纯本地规则模式）。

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

## 30 秒验证安装成功

1. **第 1 步（写一条置顶习惯）**
   新开一个对话窗口（窗口 1），发一句：
   ```text
   记住：以后回答问题先给结论，再分点说明
   ```
2. **第 2 步（新开窗口看自动生效）**
   等 2 秒钟，**再新开一个窗口（窗口 2）**，不用提“记忆”两个字，直接问一个普通问题（比如 `讲讲 HTTP 和 HTTPS 的区别`）——如果它直接按“先给结论、再分点”的方式回答你（或者直接问 `你记得我有哪些习惯？` 能答出来），说明跨窗口记忆已经生效。
3. **第 3 步（看看后台自动整理是否跑通）**
   正常聊几轮工作内容后停下等 3 分钟，或者直接在对话里对 AI 说：
   ```text
   同步一下记忆，然后看看现在的记忆状态
   ```
   看到状态里 `"backend": "codex"` 且 `VERSION` 数字增加，就说明后台自动提炼和合并也完全跑通了。

---

## 平时怎么用？

平时**完全不用管它**，只有在下面几种情况时，像平时说话一样直接告诉 AI 就行：

| 你想做的事 | 直接在对话框里跟 AI 说 |
| --- | --- |
| 两个窗口同时开着，想让旧窗口立刻读到另一窗口刚聊的事 | `先同步一下记忆，再读一下最新的记忆` |
| 看看目前记住了什么 | `你记得我哪些习惯？` |
| 删掉某条不想要的记忆（并防止以后再记） | `忘掉关于 XX 的记忆` |
| 临时不让它学习 / 恢复学习 | `暂停记忆学习` / `恢复记忆学习` |
| 某句话里有一小段私密内容不想被记 | 用 `<private>私密内容</private>` 包起来 |
| 整场私密对话都不想被记录 | 在任意一条消息里带上 `#nomem` |

你也可以随时用记事本直接打开 `~/.gemini/agy-memory-data/memory/` 文件夹下的 `memory_summary.md`、`pinned.md` 查看或手动修改。

---

## 常见问题

- **会影响我平时用 Codex 吗？**
  不会弄乱你的 Codex 会话列表（加了 `--ephemeral` 无痕参数），不会弹窗，也不会读取或污染 Codex 自己的记忆；后台强制用最低推理档位（`low`）且每天最多调用 30 次封顶，几乎不占额度。
- **断网或 Codex 不可用怎么办？**
  遇到网络抖动会自动临时切到本地规则顶替（首次冷却 5 分钟），网络恢复后下一次会自动切回 Codex，无需手动切换。
- **可以 100% 纯离线、不联网使用吗？**
  可以。打开 `~/.gemini/agy-memory-data/config.json`，把 `"backend": "codex"` 改成 `"backend": "local"` 即可全程纯本机运行（使用 Codex 模式时也可在 ChatGPT 设置中关闭“用于改进模型”）。

---

## 进阶：命令行管理与开发自测（可选）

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
