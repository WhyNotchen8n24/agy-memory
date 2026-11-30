# agy-memory

> **给 Google Antigravity 装上“真记性”——新开窗口不失忆，你的习惯、项目进度，甚至几周前写过的代码和方案，一句大白话就能找回来。**

![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933)
![Zero Dependencies](https://img.shields.io/badge/%E4%BE%9D%E8%B5%96-0%20%E7%AC%AC%E4%B8%89%E6%96%B9%E5%8C%85-blue)
![No Daemon](https://img.shields.io/badge/%E5%90%8E%E5%8F%B0-0%20%E5%B8%B8%E9%A9%BB%E8%BF%9B%E7%A8%8B-brightgreen)
![Local First](https://img.shields.io/badge/%E5%AD%98%E5%82%A8-%E7%BA%AF%E6%9C%AC%E6%9C%BA%20Markdown-orange)
![License: MIT](https://img.shields.io/badge/License-MIT-lightgrey)

平时用 Antigravity，每次新开窗口 AI 都像失忆一样——喜欢的回答风格、干活规矩、项目做到哪了，全得重头再讲；想翻回上周在某个窗口写过的一段代码或跑过的命令，更得一个个点开老窗口肉眼找。

装上 **`agy-memory`** 之后平时**完全不用管它**，照常聊天干活就行：它会悄悄记住你的习惯和进展，需要查旧代码、旧资料时也能跨所有历史窗口直接帮你捞出来。

---

## 装之前 vs 装之后

| 常见场景 | 没装之前 | 装上 `agy-memory` 之后 |
| :--- | :--- | :--- |
| **新开对话窗口** | 每次都要重复“用大白话、先给结论、别乱删文件” | **0.09 秒**自动带上你的长期习惯和近期动态，开口就能接上话 |
| **同文件夹干多件事** | 写代码、记笔记、改配置混在一起，AI 经常串台 | 自动按主题分开记录，标清 `[进行中 / 已完成 / 计划]`，做完自动翻新 |
| **翻以前写过的代码/资料** | 记不清在哪个老窗口，手动翻半天还找不到 | 直接说一句“帮我找一下上次写的 XX 代码”，**30 毫秒**跨所有窗口原样捞出 |
| **整理复盘笔记** | 聊天里混着一堆工具报错和思考废话，没法直接复制 | 一句话把某场历史对话洗干净，导出成清爽的 Markdown 笔记 |
| **长期占用 & C 盘焦虑** | 担心装个插件常驻吃内存、越用越卡、塞满 C 盘 | **0 常驻后台**，平时占 0 MB 内存；支持 `--data-dir` 一键把数据放 D 盘 |

---

## 它是怎么工作的？（三层记忆，平时不卡、查细不漏）

为了既不拖慢开窗口速度、又能找回很久以前的详细代码，`agy-memory` 采用**按需逐层下钻**的设计：

```text
新开窗口（平时只看第 1 层，0.09 秒，极省 Token）
  │
  ├─ 第 1 层：精简总目录（memory_summary.md + pinned.md）
  │           自动记住沟通习惯、禁忌、各项目当前进度（字数硬封顶，不撑爆上下文）
  │
  ├─ 第 2 层：180 天提炼归档（rollouts/*.md）
  │           只有追问某个任务的前因后果时，AI 才顺着目录按需去翻对应小归档
  │
  └─ 第 3 层：跨窗口原文与代码流式回溯（recall / chat）
              追问具体代码、命令、/plan 方案或装插件前的老对话时，流式直读本机原生日志
              （不在插件目录重复存原话，不占双倍硬盘，支持一键清洗导出 Markdown）
```

---

## 核心亮点

1. **全自动学习，不用你操心**
   照常聊天干活就行。每段对话停下来满 **3 分钟**（或连续聊满 **6 轮**），后台自动调用本机 Codex（断网或没装自动切纯本地规则），把长期有用的习惯和任务进展提炼成简短要点，整理完进程立刻退出。
2. **明确交代的事，1～2 秒立刻生效**
   对话里说一句 `记住：...`（例如 `记住：以后回答先给结论，再用大白话分点`），不用等 3 分钟，本轮结束 1～2 秒立刻写入置顶规则；带上“这个项目/本项目”则只对当前项目生效。
3. **一句大白话找回历史代码、命令和 `/plan` 方案**
   不光能搜聊天文字，连 AI 用 `write_file` / `edit_file` 写进文件里的完整代码、跑过的终端命令、`/plan` 定下的方案全都能搜回来（包括安装插件之前的老窗口），还支持一键把整场对话洗掉废话导出成干净的 `.md` 笔记。
4. **极度轻量，用一两年也不会变慢**
   - 纯 Node.js 内置模块编写，**0 第三方依赖**，**0 常驻后台进程**；
   - 搜历史日志采用 `64KB` 流式分块 + 先粗筛再解析，哪怕单行几十 MB 的工具输出垃圾也能秒跳过，绝不爆内存；
   - 支持 `--data-dir` 把所有记忆、归档和日志放到 **D 盘**等自定义位置，不挤占 C 盘空间。
5. **纯本机存储，隐私握在自己手里**
   - 插件数据目录只存提炼后的纯 Markdown 要点和编码元数据，**不另存聊天原话**，自带本地 Git 版本记录，随时可查看、删改或回滚；
   - 提炼、检索、导出全链路自动给密钥、密码、Token、手机号、身份证、邮箱和本机用户名打码，个人健康/住址/薪资/他人联系方式等敏感内容自动过滤；
   - 支持 **`<private>...</private>` 局部隐身** 和 **`#nomem` 整场无痕**（就算最后一句才补 `#nomem`，整场对话也会立刻隐身不可搜）。

---

## 一键安装

**前置条件**：电脑已安装 **Node.js ≥ 20** 和 Antigravity（推荐已安装并登录 OpenAI Codex 桌面版或 CLI；未安装或断网会自动切换为纯本地规则模式）。

### 方式一：复制一句话发给你的 Antigravity AI 自动安装（最省事）

直接把下面这句话复制到 Antigravity 对话框发送即可：

```text
请将 https://github.com/WhyNotchen8n24/agy-memory.git 克隆到临时目录，运行其中的 node scripts/install.mjs install 完成 agy-memory 插件全局安装并查看 doctor 自检结果，最后给我打开插件页面的链接。
```

> 想直接把记忆数据存到 D 盘？把上面命令里的 `install` 改成 `install --data-dir "D:\agy-memory-data"` 即可。

### 方式二：终端手动安装

```bash
git clone https://github.com/WhyNotchen8n24/agy-memory.git
cd agy-memory

# 默认安装（数据存在 ~/.gemini/agy-memory-data）
node scripts/install.mjs install

# 或指定把数据放到 D 盘（推荐 Windows 用户，旧数据会自动无损复制过去）
node scripts/install.mjs install --data-dir "D:\agy-memory-data"
```

安装完成后 Antigravity 会自动发现并启用插件，**新开对话窗口立即生效**。在对话中点击 `[AGY Memory](customization://agy-memory)` 可随时开关或卸载。

> **关于 `--data-dir` 迁盘说明**：如果旧默认目录已有记忆而新目录为空，安装器会自动把现有记忆、归档和 Git 历史逐文件无损复制过去（跳过 `trash`，保留旧目录不擅自删除，方便你核对后自行清理）。新路径记录在插件目录的 `.data-dir` 中，以后重跑普通 `install` 升级不会丢失配置。

---

## 30 秒验证安装成功

1. **测置顶习惯**：新开窗口 1，发一句：
   ```text
   记住：以后回答问题先给结论，再分点说明
   ```
2. **测跨窗口生效**：等 2 秒钟，**新开窗口 2**，直接问一个普通问题（比如 `讲讲 HTTP 和 HTTPS 的区别`）——如果它直接按“先给结论、再分点”回答，或者问 `你记得我哪些习惯？` 能答出来，说明跨窗口记忆已经跑通。
3. **测历史代码/资料回溯**：在新窗口随便问一句你以前聊过的事（比如 `帮我找一下我之前写过的 XX 代码`），看它是否能跨窗口把原代码或原推导捞出来。
4. **测后台自动提炼（可选）**：聊几轮后等 3 分钟，或直接发 `同步一下记忆，然后看看现在的记忆状态`，看到 `"backend": "codex"` 且 `VERSION` 增加即代表后台提炼完全通畅。

---

## 平时怎么用？

平时**完全不用管它**，只有在需要查、找旧代码、导笔记或管理记忆时，直接跟 AI 说大白话就行：

| 你想做的事 | 直接在对话框里跟 AI 说 |
| :--- | :--- |
| 找回以前写过的代码、跑过的命令或 `/plan` 方案 | `帮我找一下以前写的 XX 代码，给我看完整上下文` |
| 把某场旧对话洗干净存成学习/复盘笔记 | `把刚才找到的那场对话清洗后导出成 Markdown 笔记放到 D:\notes` |
| 两个窗口同时开着，想让旧窗口立刻读到另一窗口刚聊的事 | `先同步一下记忆，再读一下最新的记忆` |
| 看看目前记住了什么 | `你记得我哪些习惯？` |
| 删掉某条不想要的记忆（并防止以后再记/再被搜出） | `忘掉关于 XX 的记忆` |
| 临时暂停 / 恢复自动学习 | `暂停记忆学习` / `恢复记忆学习` |
| 某句话里有一小段私密内容不想被记或被搜到 | 用 `<private>私密内容</private>` 包起来 |
| 整场私密对话都不想被记录和检索 | 在任意一条消息里带上 `#nomem` |

你也可以随时用记事本直接打开数据目录（默认 `~/.gemini/agy-memory-data/`，或你用 `--data-dir` 指定的目录）下的 `memory/memory_summary.md`、`memory/pinned.md` 查看或手动编辑。

---

## 常见问题

- **会影响我平时用 Codex 吗？**
  不会。后台调用加了 `--ephemeral` 无痕参数，不会弄乱你的 Codex 聊天列表，也不会读取或污染 Codex 自己的记忆；强制使用最低推理档（`low`）且每天最多 30 次封顶，几乎不占额度。
- **断网或没装 Codex 能用吗？**
  可以。断网或调用失败会自动降级为纯本地规则模式（5 分钟起阶梯冷却），网络恢复后自动切回 Codex；如果想 100% 离线使用，打开数据目录下的 `config.json`，把 `"backend": "codex"` 改成 `"backend": "local"` 即可。
- **为什么装完之后感觉不到它在跑？**
  这就是设计目标——它没有常驻后台进程，也不在中途插话打断你。平时只在开窗口和停下来时悄悄跑零点零几秒，只有你需要它时才站出来。

---

<details>
<summary><b>进阶：命令行管理与开发自测（点击展开）</b></summary>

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
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs recall 模电 共模增益 --workspace "D:\c"
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs recall validateConsolidation --code
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs chat 2b55a0ed --range 10-20
node ~/.gemini/config/plugins/agy-memory/scripts/memctl.mjs chat 2b55a0ed --out "D:\notes\历史笔记.md"

# 源码仓库内运行离线测试套件（72 项）与钩子耗时基准
node --test
node scripts/bench-hooks.mjs
```

</details>

MIT License
