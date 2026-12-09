<p align="center">
  <img src="docs/images/logo.svg" width="96" height="96" alt="欧文翻译 Logo" />
</p>

<h1 align="center">欧文翻译</h1>

<p align="center">
  网页双语翻译、视频双语字幕、AI 智能分句与多路径备用路由。<br />
  纯本地运行 · 自定义 AI / 传统翻译服务 · 本地术语库 · 多服务文本对比
</p>

<p align="center">
  <a href="https://github.com/Cui-Owen/OwenTranslation/releases/tag/v1.2.0">
    <img src="https://img.shields.io/badge/Release-v1.2.0-E2412A?style=for-the-badge" alt="Release v1.2.0" />
  </a>
  <img src="https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-15171C?style=for-the-badge" alt="Chrome / Edge Manifest V3" />
</p>

<p align="center">
  <img src="docs/images/hero-overview.png" width="100%" alt="欧文翻译：朱批极简弹窗、智能版式适配与 SPA 稳态守护、AI 智能分句字幕与多服务对比侧栏" />
</p>

---

## 安装

1. 前往 [Releases (v1.2.0)](https://github.com/Cui-Owen/OwenTranslation/releases/tag/v1.2.0) 下载 `欧文翻译 v1.zip`，解压得到「欧文翻译」目录。
2. 打开 `edge://extensions` 或 `chrome://extensions`，开启右上角**开发者模式**。
3. 点击**加载解压缩的扩展**，选择解压后的目录，刷新需要翻译的网页即可使用。

---

## 核心亮点

- **多路径备用路由与高并发分流**：按场景（网页、输入框、悬停、字幕、划词）配置主服务与多条备用链路；遇到 `401/402/403` 或硬限流 `429` 时快速失败并自动切换，支持批量部分失败无损续翻、跨标签页共享熔断冷却，以及主路径满载时将溢出批次并行分流至健康的「并行协助」备用服务。
- **智能版式适配与 SPA 动态稳态**：支持双语对照与仅译文切换，在截断、限高等放不下双语的位置自动切换仅译文并支持悬停查看原文；在 X 长文/时间线、Facebook Marketplace、flatmates 等 React/SPA 动态重建 DOM 的页面下同步守护译文态，避免闪回原文或段落清空，并自动跳过已是目标语言的文本。
- **视频双语字幕与 AI 智能分句**：使用所选任意 AI 服务为 YouTube 自动字幕重新划分自然句界，严格保留词序与时间轴，边界缓存按服务和模型区分并保留 7 天，失败时平滑回退本地规则；支持本地导出 SRT / VTT。
- **本地术语库与多服务对比侧栏**：本地维护术语库（支持 CSV 导入导出、文章术语抽取与译法调整）；文本侧栏支持多目标语言、多服务并行对比、朗读、复制与重试。
- **纯本地、零遥测的朱批界面**：React + Radix + Tailwind 重构弹窗、设置页与文本侧栏，支持简体、繁体、英文三语与深浅色主题，无账号登录与远端上报。

---

## 多路径路由与高并发加速

<p align="center">
  <img src="docs/images/routing-architecture.png" width="100%" alt="欧文翻译设置页备用路径配置与跨标签页多路径调度引擎" />
</p>

---

## 功能一览

| 功能 | 内容 |
|---|---|
| 网页翻译 | 双语 / 仅译文（放不下双语的紧凑区域自动仅译文，悬停看原文）、网站与语言规则、悬停、划词、输入框翻译、SPA 动态防闪回 |
| 多路径路由 | 按场景配置备用路径与优先级、跨标签页冷却熔断与一键恢复、高并发溢出并行协助、部分失败无损续翻 |
| 视频字幕 | 双语字幕、字幕样式、YouTube 自动字幕 AI 智能分句、本地 SRT / VTT 导出 |
| 智能上下文 | 使用所选 AI 服务生成文章主题、术语与风格摘要 |
| 术语库 | 本地编辑、CSV 导入导出、文章术语抽取与译法调整 |
| 文本侧栏 | 多目标语言、多服务对比、朗读、复制、重试 |
| 设置与数据 | 简体、繁体、英文界面；深浅主题；配置导入导出、历史恢复、快捷键 |

---

## 翻译服务与 Magpie 集成

内置 12 类服务模板：Bing、Google、DeepL、DeepLX、Magpie、OpenAI、Claude、Gemini、DeepSeek、OpenRouter、Ollama 与通用 OpenAI 兼容接口。

在「设置 → 翻译服务」中添加服务并填写地址、模型与密钥：
- **Magpie**：默认地址为 `http://127.0.0.1:3425/v1/chat/completions`，默认识别 Key 为 `magpie-owen-translation`。内置 `127.0.0.1` / `localhost` 双 Host 轮询以突破浏览器单域 6 连接并发上限；仓库中的 [`magpie-plugin/`](magpie-plugin/) 提供本地 Magpie Agent 插件，用于在 Magpie 界面中识别「欧文翻译」并显示名称与图标。
- **AI 智能分句**：在「视频字幕 → YouTube 专属设置」中选择任意已配置的 AI 服务；分句缓存仅保存边界索引，按服务与模型区分并保留 7 天。

---

## 快捷键

| 操作 | 默认快捷键 |
|---|---|
| 翻译 / 还原网页 | `Alt+A` |
| 打开文本侧栏 | `Alt+S` |
| 输入框翻译 | `Alt+I` |

其他快捷键可在设置页及浏览器扩展快捷键页面自定义。

---

## 从源码构建

需要 Node.js 22.12+ 和 Python 3：

```sh
npm ci
npm run build
npm test
npm run package
```

构建产物输出至 `extension/`（可直接作为未打包扩展加载）；打包产物输出至 `outputs/欧文翻译 v1.zip`、`outputs/SHA256SUMS.txt` 与 `outputs/release.json`。

---

## 项目结构

| 目录 | 内容 |
|---|---|
| `ui/` | React、Radix、Tailwind 弹窗、设置页与文本侧栏源码 |
| `scripts/` | 构建、多路径路由调度、动态稳态补丁、字幕分句、品牌资源与打包工具 |
| `upstream/` | 构建基线资源 |
| `magpie-plugin/` | 本地 Magpie Agent 识别插件（名称与图标） |
| `tests/` | 构建完整性、界面、配置、多路径路由、稳定性、术语、字幕与划词回归套件 |
| `docs/` | 工程说明与视觉展示图（`docs/images/`） |

生成目录、依赖和本地工作数据不进入 Git。主分支为 `main`，当前版本标签为 `v1.2.0`。
