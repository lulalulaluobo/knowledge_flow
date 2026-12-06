# Knowledge Flow · 知识流

Obsidian 插件。选择资料库后，知识流一次展示一篇笔记，让你重新读到自己积累的内容。

## 安装

需要 Obsidian 1.12.4 或更新版本。发布包见 [GitHub Releases](https://github.com/lulalulaluobo/knowledge_flow/releases/latest)。

### 使用 BRAT

1. 在 Obsidian 的「第三方插件」中安装并启用 [BRAT](https://community.obsidian.md/plugins/obsidian42-brat)。
2. 打开命令面板，运行 **BRAT: Add a beta plugin for testing**。
3. 输入仓库地址 `https://github.com/lulalulaluobo/knowledge_flow`。版本选择 **Latest**，或者指定发布标签 `0.3.2` 固定版本。
4. 安装后，在「第三方插件」中确认 **Knowledge Flow** 已启用。

### 手动安装

从 [最新 Release](https://github.com/lulalulaluobo/knowledge_flow/releases/latest) 下载 `main.js`、`manifest.json` 和 `styles.css`，放入 Vault 的 `.obsidian/plugins/knowledge-flow/`。重新加载 Obsidian，然后启用 **Knowledge Flow**。升级时保留同目录的 `data.json`。

## 快速开始

1. 在插件设置里添加一个或多个资料库文件夹。
2. 点击侧栏书本图标，或运行 `Open Knowledge Flow`。
3. 在顶部切换「随机」「关联漫游」「个人推荐」。用底部按钮翻页，手机也可以在底部滑动区上下滑动。

## v0.3.2 移动端全屏

- 手机上打开知识流时，默认收起 Obsidian 的标题栏和浮动底栏。点击右上角的「退出全屏」可恢复，离开知识流也会恢复。
- 全屏时，轻点正文中央可收起阅读工具栏。再次轻点正文，或点击右下角的「显示阅读工具栏」，即可找回翻页按钮和退出入口。

## v0.3.1 阅读界面

- 阅读页使用单栏排版，路径和推荐理由跟随笔记标题。长文的滚动进度显示在工具栏下方。
- 底栏保留前后翻页和打开原文。推荐反馈放在顶部的书签菜单里，移动端沿用底部滑动区。
- 设置页将阅读总览、覆盖率和每周不同笔记数分别成组，支持 Obsidian 的浅色与深色主题。
- 阅读布局参考 [Related Carousel](https://github.com/matthew-pot/obsidian-related-carousel)，底栏和窄屏触控参考 [Swipe Triage](https://github.com/scottiebakana/obsidian-swipe-triage)。

## v0.3 个人推荐

- 在阅读页选择「个人推荐」，按双链关联、间隔复习、低曝光和随机探索混合推荐。默认权重依次为 40%、30%、20% 和 10%。插件设置可调节相对权重或恢复默认值，修改会用于下一次新推荐。
- 有效阅读后，复习间隔依次为 1、3、7、14 和 30 个本地自然日。同一篇笔记当天最多推进一次，复习分支优先抽取逾期比例较高的笔记。低曝光分支从有效阅读和曝光次数较低的前 20% 抽取，同分时随机进入候选。
- 阅读页可标记「重要」或「减少推荐」。标记影响个人推荐里的关联、复习和低曝光分支。随机探索继续均匀抽取。
- 设置页显示近 7 天和 30 天的阅读覆盖率、未有效阅读篇数，以及本周和前 3 周有效阅读过的不同笔记数。
- 升级时保留原有的 `data.json`。插件会从旧版记录中已知的有效阅读日期初始化复习等级，并保留原有模式、资料库和阅读统计。

## v0.2 双链漫游

- 阅读页顶部可切换「随机」和「关联漫游」。默认使用随机模式，切换后会记住选择。
- 关联漫游从当前笔记出发。每次新推荐有 70% 的概率尝试关联分支，优先直接出链和反链，其中互链权重为 4，单向直连权重为 3。直接关联用尽后，均匀抽取符合要求的两跳候选。
- 其余 30% 和关联候选不足时，从整个资料库随机探索。库外笔记可以连接两篇库内笔记。推荐会避开当前笔记和最近展示过的五篇，候选不足时优先放回最早展示的笔记。
- 阅读页显示「直接关联」「间接关联」或「随机探索」。切换模式后，前后历史仍保留原有笔记和推荐理由。

## v0.1 随机阅读

- 在插件设置或阅读页的「资料库」中添加一个或多个文件夹，子文件夹会自动纳入。
- 从侧栏或命令面板运行 `Open Knowledge Flow`。用前后按钮、桌面方向键或手机上下滑动切换。长笔记可原生滚动，在边界开始下一次滑动即可切换，底部也有独立滑动区。
- 点击「打开原文」进入 Obsidian 原生笔记页。插件设置显示当前资料库的阅读覆盖数、累计时间及单篇记录。
- 每次成功展示计一次曝光。每次展示的活跃停留累计满 5 秒算一次有效阅读。空闲 90 秒和切到后台后暂停计时。
- 设置和统计保存在插件目录的 `data.json`，日聚合保留最近 30 个本地自然日。移动或重命名会继承记录，删除会保留历史记录。

## 本地构建

需要 Node.js 24 和 npm。

```sh
npm ci
npm test
npm run build
```

开发时可运行 `npm run dev` 持续构建。构建完成后，可将三个安装文件复制到独立测试 Vault。对照 [Obsidian 插件构建文档](https://docs.obsidian.md/plugins/build)。

## 底座和开发记录

阶段 1 实现了 PRD 的 P1-01 到 P1-06。构建采用 Obsidian 官方示例的 TypeScript、esbuild 和 CommonJS 方式，生成独立插件。IntelliScroll 的视图同时耦合了多卡片流、预设和调度，复用整套底座需要拆除这些行为。四个项目只参考各自的交互和实现思路，未复制源代码。运行时只使用 Obsidian 提供的 API。

| 参考 | 固定提交 | 核对结果 |
| --- | --- | --- |
| [IntelliScroll](https://github.com/lmce72/intelliscroll/tree/ab4dc48a9b4b4d5e6aff39eb9d78617950d67b99) | `ab4dc48` | MIT。核对了筛选、渲染、调度耦合与 Node 测试。 |
| [Related Carousel](https://github.com/matthew-pot/obsidian-related-carousel/tree/a2033a51c207643a3e61ca080df6c451acde7498) | `a2033a5` | MIT。核对了单篇渲染、锚点与关联排序测试。 |
| [Note Visit Tracker](https://github.com/zachfara/note-visit-tracker/tree/22084b66e1354a52e8e1b42735e1364465ecb882) | `22084b6` | MIT。核对了计时、空闲与重命名逻辑。该提交未提供独立测试脚本。 |
| [Swipe Triage](https://github.com/scottiebakana/obsidian-swipe-triage/tree/abd3fa2296a69dd29430318a8867eb04c72e8a0e) | `abd3fa2` | MIT。核对了滚动边界、手势和视图测试。 |
| [Obsidian Sample Plugin](https://github.com/obsidianmd/obsidian-sample-plugin/tree/9bb372bc7f23d8b0e3cf0e2f3bb4c6ef26e63b34) | `9bb372b` | ISC。参考了清单、公开 API 入口及打包方式。 |

需求和完整验收单见 [Knowledge-Flow-PRD.md](Knowledge-Flow-PRD.md)。

## 验证结果

### v0.3.2

- 在 Android 模拟器的 Obsidian 1.15.1 中验证了默认全屏、轻点正文隐藏工具栏、边界滑动翻页、退出全屏，以及打开原文和禁用插件后恢复原生导航。

### v0.3.1

- 构建与 27 项自动化回归测试通过。
- 在独立 Obsidian 测试 Vault 中检查了 320、375、414、768 像素的阅读栏宽度、浅色与深色主题、长文滚动进度、反馈菜单、阅读历史和统计布局。
- 手机真机验收仍待完成。

### v0.3

- 构建与 27 项自动化测试通过。固定随机种子验证了混合分支、候选筛选、反馈权重和回退，并覆盖复习间隔、覆盖率及旧版数据迁移。
- 在 Obsidian 1.15.1 的独立测试 Vault 中验证了滑块归一化、恢复默认值、下一次新推荐立即采用当前权重、反馈、统计展示，以及重载后恢复模式、权重和反馈。
- 手机真机验收仍待完成。

### v0.2

- 构建与 19 项自动化测试通过，包含 v0.1 回归。
- 在 Obsidian 1.15.1 的独立测试 Vault 中验证了一阶和二阶关联、随当前笔记重新计算、模式切换后的历史与理由、编辑与移动后的索引更新、库外和已删除笔记过滤。重载后恢复所选模式及既有阅读统计。
- 手机真机验收仍待完成。

### v0.1

- `npm run build` 和 11 项自动化测试通过。
- 在 Obsidian 1.15.1 桌面端独立测试 Vault 中选中两个资料库及一个重叠子目录。实际连续阅读 34 篇，一轮无重复，排除了同名前缀的库外文件夹。验证了长 Markdown、原文跳转、历史回退和前进、有效阅读记录、重命名继承以及插件重载后恢复设置。
- 实际手机上的连续阅读、滚动与滑动手势，以及系统后台切换仍待验收。
