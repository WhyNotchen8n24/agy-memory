# agy-memory

> **给 Google Antigravity 装上“跨窗口真记性”——换个新窗口照样记得你刚刚聊过什么、你的沟通和工作习惯、之前项目的进展，连几周前写过的代码和资料也能一句大白话翻出来。**

![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933)
![Platform](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%7C%20macOS%20%7C%20Linux-informational)
![Zero Dependencies](https://img.shields.io/badge/%E4%BE%9D%E8%B5%96-0%20%E7%AC%AC%E4%B8%89%E6%96%B9%E5%8C%85-blue)
![No Daemon](https://img.shields.io/badge/%E5%90%8E%E5%8F%B0-0%20%E5%B8%B8%E9%A9%BB%E8%BF%9B%E7%A8%8B-brightgreen)
![Local First](https://img.shields.io/badge/%E5%AD%98%E5%82%A8-%E7%BA%AF%E6%9C%AC%E6%9C%BA%20Markdown-orange)
![License: MIT](https://img.shields.io/badge/License-MIT-lightgrey)

装上 **`agy-memory`** 之后平时**完全不用管它**，照常聊天干活就行：它会全自动把你的跨窗口记忆串起来，开哪个新窗口都能直接接上话。

> 如果你是从 **OpenAI Codex** 转来用 Antigravity，怀念那种开新窗口不用重交代、多任务不串台的记忆体验——这个插件的底层架构正是深度对齐了 **Codex `memories_v2`** 的记忆思路，同时额外补齐了**秒级置顶记住、跨窗口流式翻找原代码和资料、自定义数据目录**以及更细的本机隐私控制。

---

## 装之前 vs 装之后

| 日常场景 | 没装之前 | 装上 `agy-memory` 之后 |
| :--- | :--- | :--- |
| **跨窗口接着干活** | 在窗口 A 聊完或做到一半，新开窗口 B 彻底失忆，前因后果全得重讲 | 新开窗口直接知道你刚刚在别的窗口聊了什么、进度走到哪，开口就能接着干 |
| **记住你的说话和工作习惯** | 每次新开窗口都要重复交代“用大白话、先给结论、别乱删文件” | 平时聊着聊着自动记住，说一句 `记住：...` 更是 1～2 秒立刻生效，以后每个新窗口自动按你的习惯来 |
| **新窗口问之前项目的事** | 隔几天或换窗口问老项目的方案、进度、踩过的坑，AI 一问三不知 | 新窗口直接问之前项目的事就能答上来，还能按需顺着归档翻出当时的背景细节 |
| **翻找以前聊过的代码和资料** | 记不清哪天在哪个窗口写过某段代码、推过某个公式，只能一个个老窗口肉眼找 | 直接说一句“帮我找一下上次写的 XX 代码 / XX 推导”，跨所有历史窗口把原文和代码捞出来，也支持导出干净的 Markdown 笔记 |

---

## 它是怎么工作的

底子对齐 **Codex `memories_v2`** 的“单一精简总目录 + 静态归档按需读取”两阶段机制，并在此基础上扩出了第 3 层原生日志流式回溯，兼顾平时极速响应和追问细节不漏代码：

```text
新开窗口：平时只读第 1 层，不到 0.1 秒，不拖慢对话
  │
  ├─ 第 1 层：精简总目录 memory_summary.md + pinned.md
  │           跨窗口自动带上你的习惯、禁忌和各项目近期进度
  │
  ├─ 第 2 层：180 天提炼归档 rollouts/*.md
  │           问到某个老任务的来龙去脉时，AI 顺着目录按需翻对应的小归档
  │
  └─ 第 3 层：跨窗口原文与代码回溯 recall / chat
              追问具体某段代码、终端命令、公式资料或 /plan 方案时，按需流式翻找本机原生日志
              连安装插件之前的老窗口也能搜到，有需要可顺手导出成干净的 Markdown
```

---

## 插件优点

1. **全自动，不用你操心**
   平时照常聊天就行，不用手动记笔记或写提示词。对话停下来满 **3 分钟**或连续聊满 **6 轮**，后台自动整理并在整理完立刻退出；明确说 `记住：...` 则 **1～2 秒**置顶生效，带上“这个项目”或“本项目”可只对当前项目生效。
2. **干多件事不串台，进度自动翻新**
   就算你在同一个文件夹底下既写代码、又记学习笔记、又处理别的事，它也会按主题分开记录、标清 `[进行中 / 已完成 / 计划]`；事情做完后旧的 `[进行中]` 自动翻新成 `[已完成]`，还会提醒 AI 改代码前先核对真实源文件，不被过时记忆带偏。
3. **极度轻量，长期用也不卡、不乱占系统盘**
   - 支持 **Windows / macOS / Linux**，纯 Node.js 内置模块编写，**0 第三方依赖**，**0 常驻后台进程**，平时占 0 MB 运行内存，开新窗口仅需 **0.08～0.1 秒**；
   - 翻查历史代码采用流式分块直读本机原生日志，**不在插件目录重复存一份聊天原文**，不占双倍硬盘；
   - 支持 `--data-dir` 自定义记忆数据目录，Windows 用户可一键放到 **D 盘**不挤占 C 盘空间。
4. **纯本机存储，隐私握在自己手里**
   - 所有记忆都是你本机可随时用任意文本编辑器打开修改的纯 Markdown 文件，自带本地 Git 版本记录，写歪了随时可回滚；
   - 提炼、搜索、导出全链路自动抹掉密钥、密码、Token、手机号、身份证、邮箱和本机用户名，个人敏感信息自动过滤；
   - 支持 **`<private>...</private>` 局部隐身** 和 **`#nomem` 整场无痕**，就算最后一句才补 `#nomem`，整场对话也会立刻隐身不可搜。

---

## 一键安装

**前置条件**：电脑已安装 **Node.js ≥ 20** 和 Antigravity；推荐同时安装并登录 OpenAI Codex 桌面版或 CLI，未安装或断网时会自动切为纯本地规则模式。

### 方式一：让 Antigravity AI 自动安装

直接把下面这句话复制到 Antigravity 对话框发送即可：

```text
请将 https://github.com/WhyNotchen8n24/agy-memory.git 克隆到临时目录，运行其中的 node scripts/install.mjs install 完成 agy-memory 插件全局安装并查看 doctor 自检结果，最后给我打开插件页面的链接。
```

> 想自定义数据目录比如放到 Windows D 盘，把上面命令里的 `install` 改成 `install --data-dir "D:\agy-memory-data"` 即可。

### 方式二：终端手动安装

```bash
git clone https://github.com/WhyNotchen8n24/agy-memory.git
cd agy-memory

# 默认安装：数据存在 ~/.gemini/agy-memory-data
node scripts/install.mjs install

# 自定义数据目录：例如放到 Windows D 盘，旧数据会自动无损复制过去
node scripts/install.mjs install --data-dir "D:\agy-memory-data"
```

安装完成后 Antigravity 会自动发现并启用插件，**新开对话窗口立即生效**。在 Antigravity 的插件管理页可以随时查看、开关或卸载。

> **自定义目录与迁盘说明**：使用 `--data-dir` 时，若旧默认目录已有记忆而新目录为空，安装器会把现有记忆、归档和 Git 历史逐文件无损复制过去，跳过 `trash` 并保留旧目录不擅自删除。新路径记录在插件目录的 `.data-dir` 里，以后普通 `install` 升级不会丢失配置。

---

## 30 秒验证安装成功

1. **测置顶习惯**：新开窗口 1，发一句：
   ```text
   记住：以后回答问题先给结论，再分点说明
   ```
2. **测跨窗口生效**：等 2 秒钟，**新开窗口 2**，直接问一个普通问题如 `讲讲 HTTP 和 HTTPS 的区别`——如果它直接按“先给结论、再分点”回答，或者问 `你记得我哪些习惯？` 能答出来，说明跨窗口记忆已经生效。
3. **测跨窗口找旧代码和资料**：在新窗口随便问一句以前聊过的具体内容如 `帮我找一下我之前写过的 XX 代码`，看它能否跨窗口翻出来。
4. **测后台自动提炼**：正常聊几轮后等 3 分钟，或直接发 `同步一下记忆，然后看看现在的记忆状态`——装了 Codex 会显示 `"backend": "codex"`，未装或离线模式会显示 `"backend": "local"`，只要 `VERSION` 数字增加就代表后台提炼已完全跑通。

---

## 平时怎么用

平时**完全不用管它**，只有在需要查、找旧代码、忘掉某件事或管理记忆时，直接像平时说话一样告诉 AI 就行：

| 你想做的事 | 直接在对话框里跟 AI 说 |
| :--- | :--- |
| 两个窗口同时开着，想让旧窗口立刻读到另一窗口刚聊的事 | `先同步一下记忆，再读一下最新的记忆` |
| 看看目前记住了什么 | `你记得我哪些习惯？` |
| 找回以前写过的代码、跑过的命令或聊过的资料 | `帮我找一下以前写的 XX 代码 / 上次推的 XX 公式` |
| 把某场历史对话洗干净导出成 Markdown 笔记 | `把刚才找到的那场对话清洗后导出成 Markdown 笔记放到指定路径` |
| 删掉某条不想要的记忆，并防止以后再记或被搜出 | `忘掉关于 XX 的记忆` |
| 临时暂停 / 恢复自动学习 | `暂停记忆学习` / `恢复记忆学习` |
| 某句话里有一小段私密内容不想被记或被搜到 | 用 `<private>私密内容</private>` 包起来 |
| 整场私密对话都不想被记录和检索 | 在任意一条消息里带上 `#nomem` |

你也可以随时用文本编辑器直接打开数据目录下的 `memory/memory_summary.md` 和 `memory/pinned.md` 查看或手动修改，默认路径为 `~/.gemini/agy-memory-data/`，若用了 `--data-dir` 则在你指定的目录中。

---

## 常见问题

- **以后怎么升级？不想用了怎么卸载？**
  升级只需在仓库里 `git pull` 后再跑一次 `node scripts/install.mjs install`，你已有的记忆和 `--data-dir` 路径都会原样保留；不想用了直接在 Antigravity 插件页点击卸载即可，数据目录不会自动硬删，留给你按需保留或手动清理。
- **会影响我平时用 Codex 吗？**
  不会。后台调用加了 `--ephemeral` 无痕参数，不会弄乱你的 Codex 会话列表，也不会读取或污染 Codex 自己的记忆；强制使用最低推理档 `low` 且每天最多 30 次封顶，几乎不占额度。
- **断网或没装 Codex 能用吗？**
  可以。断网或调用失败会自动降级为纯本地规则模式，按 5 分钟起阶梯冷却，网络恢复后自动切回 Codex；如果想 100% 离线使用，打开数据目录下的 `config.json`，把 `"backend": "codex"` 改成 `"backend": "local"` 即可。

---

<details>
<summary><b>进阶：命令行管理与开发自测</b></summary>

```bash
# 环境体检
node ~/.gemini/config/plugins/agy-memory/scripts/install.mjs doctor

# 查看状态 / 查看总表 / 查看某项目路由 / 强制同步 / 历史版本与回滚 / 清空移入回收目录
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs status
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs show
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs show workspace "<工作区路径>"
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs sync
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs history
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs rollback <版本号>
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs wipe --yes

# 跨窗口回溯原文/代码，再按步数精读或导出干净 Markdown 笔记
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs recall 关键词1 关键词2 --workspace "<项目路径>"
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs recall 函数名 --code
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs chat <会话短ID> --range 10-20
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs chat <会话短ID> --out "<导出路径.md>"

# 源码仓库内运行 72 项离线测试与钩子耗时基准
node --test
node scripts/bench-hooks.mjs
```

</details>

MIT License
