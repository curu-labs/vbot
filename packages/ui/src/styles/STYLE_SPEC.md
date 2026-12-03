# UI 样式开发规范

**核心技术栈**：Tailwind CSS v4

**Tailwind CSS 层级优先级**：
`@layer theme` < `@layer base` < `@layer components` < `@layer utilities` < `无层级样式（Unlayered）`

## 1. 目录与文件组织

全局样式集中存放于 `packages/ui/src/styles/` 目录下，**严禁在业务组件或页面目录中新建散落的 `.css` 文件**。

### 1.1 目录结构

```text
packages/ui/src/
└── styles/
    ├── globals.css           # 统一样式入口（核心引入、主题变量、@theme 注册、@layer base）
    └── components.css        # 自定义组件层（@layer components：第三方库覆盖、少数复杂抽象）
```

### 1.2 入口文件（globals.css）

`packages/ui/src/styles/globals.css` 是全局样式入口。以下是职责划分

1. **导入**：所有 CSS `@import` 放在样式规则之前。首先导入 Tailwind，再按需导入动画、组件库样式、令牌文件和项目样式文件。
2. **Tailwind 配置**：用 `@source` 声明需要额外扫描的源码；用 `@custom-variant` 定义项目的主题变体。
3. **主题映射**（`@theme inline { ... }`）：将 CSS 变量映射到 Tailwind 主题命名空间，供工具类生成。此处仅做映射，不在这里定义实际值，颜色、字体、字号与行高、间距、圆角、阴影都一样，取值写在令牌层。例外：动画缓动曲线（`--ease-*`）、动画预设（`--animate-*`）及其 `@keyframes` 不随主题变化，直接写在 `@theme` 中；圆角刻度（`--radius-*`）由基准令牌 `--vc-radius` 按倍数派生，倍数写在 `@theme` 中。
4. **主题 Token**（`:root`、主题选择器，如 `.dark`）：定义语义 CSS 变量及其主题值。分段顺序与 `@theme` 保持一致（见 2.2）。
5. **基础样式**（`@layer base`）：设置原生 HTML 标签（如 `body`、`h1`、`a`、`*`）的默认外观及页面级重置
6. **自定义工具**（`@utility {}`，可选，直接写在 `globals.css` 中；无需求时不添加）：用于定义功能单一、优先级最高且原生支持响应式与伪类变体（如 md:、hover:）的原子工具类
7. **组件样式**（`@layer components {}` 或 `Unlayered`）：用于封装可复用的多属性组件样式与或第三方库覆写。通过 `@import "./components.css"` 引入

> Tip: 

## 2. 多主题与 Token 定义规范

采用基于 CSS 变量的双层映射架构实现主题切换：**令牌层**负责"值"，**映射层**负责"名"，组件只使用映射层生成的工具类。

- **令牌层**：定义 `--vc-*` 语义令牌并赋予各主题的实际值
- **映射层**：把 `--vc-*` 映射为 Tailwind 的 `--color-*` 等主题变量，生成工具类

- **数据流向**：--vc-* → --color-* → bg-background

```css
@theme inline { --color-background: var(--vc-background); }

:root { --vc-background: oklch(0.99 0.005 95); }
.dark { --vc-background: oklch(0.2 0.01 95); }
```

### 2.1 主题定义
UI 默认支持 `light` 和 `dark` 主题

| 主题 | 选择器 | 说明 |
|---|---|---|
| 亮色（默认） | `:root` | 定义全部令牌的基础值 |
| 暗色 | `.dark, .vscode-dark, .vscode-high-contrast` | 仅重写随主题变化的令牌，不定义新令牌 |

**VSCode 插件端适配**：

VSCode 会向 Webview 自动注入主题类名：`.vscode-light`（亮色）、`.vscode-dark`（暗色）、`.vscode-high-contrast`（高对比）、`.vscode-high-contrast-light`（高对比亮）。因此：

- 暗色主题选择器扩展为 `.dark, .vscode-dark, .vscode-high-contrast`，`@custom-variant dark` 同步扩展，保证 `dark:` 变体与令牌切换一致：

  ```css
  @custom-variant dark (&:where(.dark, .dark *, .vscode-dark, .vscode-dark *, .vscode-high-contrast, .vscode-high-contrast *));
  ```

- `high-contrast` 默认与暗色保持一致，`high-contrast-light` 默认与亮色保持一致。如需单独适配这两种主题，在 `apps/vscode-extension/webview/src/index.css` 中修改，禁止在全局修改。

### 2.2 token 定义规范

**命名与取值**

- 统一前缀 `--vc-`，使用小写短横线命名。
- 色值定义优先使用 `oklch()` 方式，且派生色用 `color-mix` 定义。
- 令牌优先按语义命名

**状态色**

`success`、`warning`、`destructive` 三组结构一致，每组包含以下四项：

| 后缀 | 含义 | 示例 |
|---|---|---|
| 无 | 主色，用于文字、图标、实色填充 | `--vc-success` |
| `-foreground` | 主色实底上的文字色 | `--vc-success-foreground` |
| `-subtle` | 弱化底色，主色按透明度混入，用于提示背景、悬停底色 | `--vc-success-subtle` |
| `-subtle-foreground` | 弱化底色上的文字色 | `--vc-success-subtle-foreground` |

**分段顺序**

令牌层的分段顺序与 `@theme` 保持一致：

1. 颜色：基础语义色（`background`、`foreground`、`card`、`popover`、`primary`、`secondary`、`muted`、`accent`），再到状态色，再到边框与输入（`border`、`ring`、`input`），再到链接，最后是权限模式色等项目专属色。
2. 字体与排版：字体族、字号与行高。
3. 间距：`--vc-spacing`。
4. 圆角：`--vc-radius`。
5. 阴影。
6. 滚动条等没有 `@theme` 映射的杂项，放在最后。

`:root`、`.dark` 及其他主题选择器内部使用相同的分段顺序和注释，主题块只重写随主题变化的令牌，缺失的分段不用补空注释。

## 3. 样式编写规范

### 3.1 实现方式优先级

按以下顺序选择实现方式，能用靠前的就不用靠后的：

1. **Tailwind 工具类**：直接写在组件 `className` 中，是默认且首选的方式。
2. **组件变体**：当组件确实有多种尺寸、状态或语义变体时，可用 `cva` 在组件内收敛；简单组件不必为了使用 `cva` 而增加抽象。
3. **`@utility`**：用于 Tailwind 未内置且有清晰、稳定职责的可复用工具类，用 `@utility` 声明（见 3.3）
4. **`components.css`**：用于工具类不适合表达的稳定组件样式、运行时生成内容和第三方库覆盖（见 3.4）。


### 3.2 组件中的类名写法

- **使用语义工具类**：颜色、圆角、阴影等一律使用由 `@theme` 映射出的语义类，如 `bg-background`、`text-foreground`、`border-border`、`text-muted-foreground`。
- **慎重写死色值**：尽量不使用 `bg-[#fff]`、`text-[rgb(...)]`、内联 `style={{ color }}`；需要新颜色时，先在令牌层新增。
- **`dark:`克制**：语义令牌已在暗色选择器下重定义，颜色差异无需再写 `dark:` 变体；仅当暗色下结构或非颜色属性确实不同时才使用。
- **任意值克制**：优先使用 Tailwind 刻度（间距、字号、圆角）；`w-[320px]` 这类任意值仅限布局尺寸，同一数值出现多次应提升为令牌或 `@theme` 项。
- **动态类名用 `cn()`**：统一使用 `packages/ui/src/lib/utils.ts` 导出的 `cn`拼接，不手写字符串模板，避免类冲突。
- **状态色用语义类**：成功、警告、错误分别用 `success`、`warning`、`destructive` 系列类（如 `text-success`、`bg-destructive-subtle`），不使用 `danger`、`-bg` 等旧名。
- **多变体用 `cva`**：尺寸、语义等多种形态使用 `class-variance-authority` 声明（参考 `components/button/Button.tsx`），并通过 `className` 入参支持外部追加，经 `cn()` 合并。
- **类名顺序**：沿用 Prettier 的 Tailwind 插件自动排序，不手动调整。


### 3.3 自定义工具类使用 `@utility`（可选）

`@utility` 直接写在 `globals.css` 中（位于 `@layer base` 之后），不单独建文件；没有复用需求时不添加。

**适用条件**
- Tailwind 内置 utility 不适合表达该属性或效果。
- 该类有清晰、稳定的单一职责，预计可复用；不要仅为单个元素的临时样式创建全局 utility。

**写法约束**
- 使用 Tailwind v4 原生 `@utility` 声明自定义 utility，而不是手动把自定义类放进 `@layer utilities`。自定义 utility 可参与 Tailwind 变体处理；只使用与该规则语义相符、且项目构建支持的变体。
- 命名遵循 Tailwind 风格：小写短横线，描述"样式效果"，如 `no-scrollbar`、`text-stroke`、`mask-fade-b`；不使用业务词（如 `chat-title`）。
- 主题相关或重复使用的取值引用令牌；utility 应表达单一效果，不依赖某个业务组件或特定 DOM 结构。
- 同类工具相邻放置，并用注释分段（滚动条、文本、遮罩等）。
- 新增前先检查 Tailwind 内置 utility 和项目现有样式，避免重复造轮子。

```css
/* ✅ 正确：使用 @utility 定义，自动支持 md:no-scrollbar 等变体 */
@utility no-scrollbar {
  -ms-overflow-style: none;
  scrollbar-width: none;
  &::-webkit-scrollbar {
    display: none;
  }
}
```

### 3.4 `components.css` 约束

**适用场景**
- 为第三方库、Markdown 等运行时生成且无法直接添加类名的 DOM 编写样式。
- 为 React 组件提供稳定的样式抽象，且用 CSS 类表达比在模板中重复组合工具类更清晰。
- 需要伪元素、复杂状态或后代关系等选择器能力。

**写法约束**
- 必须包在 `@layer components { ... }` 内，该层优先级低于工具类，业务侧仍可用工具类覆盖。
- 类名带 `vc-` 作用域前缀（如 `.vc-markdown`、`.vc-mermaid`），避免与第三方库或 Tailwind 类冲突。

**覆盖第三方样式**
- 传统 CSS 库（AntD、Swiper、Radix 原生样式等）：在 `@layer components` 内覆盖。禁止用 `!important` 绕过层级。（如果改库提供了样式文件，先用 `@import "xxx.css" layer(base);` 将其降级到 base 层，）
- Tailwind 生态组件（Streamdown、shadcn/ui、Tremor 等）：其样式已在 utilities 层，`@layer components` 内的覆盖会被压过而失效。
  - 优先通过组件的 `className` / `classNames` 属性，用 `cn()` 合并。
  - 无法传入类名时（如运行时生成的 DOM），覆盖规则写在 `@layer` 之外，这是「必须包在 `@layer components` 内」的**唯一例外**，且必须注释说明对应组件与原因。

**管理约束**
- 一个块只管一个目标，不堆成"杂项"块。
- 第三方库升级或被移除时，同步删除对应样式，不留死样式。

## 4. App 端引入规范
`globals.css` 提供默认主题；各端（VSCode 插件、桌面端、Web）通过自己的入口 CSS 引入 ui 样式，并按需覆盖令牌以适配宿主环境。以插件端为例：`apps/vscode-extension/webview/src/index.css`。

### 4.1 入口结构

宿主入口 CSS 由「两行引入 + 覆盖段」组成：

```css
@import '@vcoder/ui/styles/globals.css';
@source './**/*.{ts,tsx}';

/* 宿主覆盖段：只覆盖 --vc-* 语义令牌 */
:root {
  --vc-background: var(--vscode-sideBar-background, oklch(0.98 0.005 95));
}
```

- `@import` 必须在最前，覆盖段必须放在 `@import` 之后，以便覆盖同优先级的默认令牌。
- 宿主源码含有自己的 Tailwind 类时，须用 `@source` 声明扫描范围，否则这些类不会生成。
- 仓库内仅允许 ui 的 `globals.css` 和各宿主的 `index.css`，不得新增其他 CSS 文件（由 `tests/ui/tailwind-architecture.test.ts` 校验）。
- 宿主没有差异时，入口只保留两行引入，不写空的覆盖段。

### 4.2 覆盖原则

宿主只覆盖 `--vc-*` 语义令牌，不覆盖 `--color-*`（映射层）和 Tailwind 工具类。但不限制 APP 端新增自定义样式。

插件端与其他 App 端的主题来源不同，写法略有差异：

- **VSCode 插件端**：主题由 VSCode 决定。取值优先引用宿主变量 `var(--vscode-*)`，并为每个主题各提供一套回退值（宿主变量缺失时使用）：亮色写在 `:root`，暗色写在 `.dark, .vscode-dark, .vscode-high-contrast`。
- **其他 App 端（桌面端、Web）**：没有宿主变量可引用，基础值写在 `:root`，暗色写在 `.dark`。主题类名由应用自身维护。

> 注意：回退值须写具体色值，且统一使用 `oklch()`（与 2.2 保持一致），不要引用自身（如 `--vc-link: var(--vscode-x, var(--vc-link))`）。同一选择器内的自引用会形成循环，整条声明失效，也不会退回 ui 的默认值。回退值应与 ui 令牌层对应主题下的默认值保持一致，避免宿主缺失变量时出现色差。

### 4.3 示例

以调整链接色为例。

**VSCode 插件端**

```css
@import '@vcoder/ui/styles/globals.css';
@source './**/*.{ts,tsx}';

:root {
  --vc-link: var(--vscode-textLink-foreground, oklch(0.62 0.19 260));
  --vc-link-hover: var(--vscode-textLink-activeForeground, oklch(0.55 0.22 263));
}

.dark,
.vscode-dark,
.vscode-high-contrast {
  --vc-link: var(--vscode-textLink-foreground, oklch(0.71 0.14 255));
  --vc-link-hover: var(--vscode-textLink-activeForeground, oklch(0.81 0.1 252));
}
```

**其他 App 端（如桌面端）**

```css
@import '@vcoder/ui/styles/globals.css';
@source './**/*.{ts,tsx}';

:root {
  --vc-link: oklch(0.55 0.2 260);
  --vc-link-hover: oklch(0.48 0.22 262);
}

.dark {
  --vc-link: oklch(0.75 0.14 258);
  --vc-link-hover: oklch(0.82 0.11 255);
}
```

### 4.4 禁止事项

- 在组件中写死色值，或用 `!important`、深层选择器去压默认样式。
- 在宿主 CSS 中新增 `--vc-*` 之外的变量体系，或重复定义 `@theme`。
- 在宿主入口给单个组件写样式；组件差异应通过 `className` 或 `variant` 在组件内表达。
- 在宿主中新增除 `index.css` 之外的 CSS 文件。

## 5. 工程化与审查清单

### 5.1 自动化工具建议
*   **类名排序**：可配置 `prettier-plugin-tailwindcss`，并在使用自定义主题时设置正确的 `tailwindStylesheet` 路径。插件提供一致的 Tailwind 类名排序；这是格式化约定，不是 CSS 层叠顺序或“盒模型顺序”的保证。
*   **类名扫描**：在生产构建中验证动态状态、条件分支和宿主源码所需的类都已被扫描；运行时拼接的类名应改为完整静态映射或通过 `@source inline()` 明确包含。
*   **可访问性检查**：验证主要前景/背景组合的对比度、键盘焦点可见性、非颜色状态提示、减少动态效果偏好，以及支持时的高对比度/强制颜色模式。


### 5.2 自动审查

| 命令 | 作用 |
|---|---|
| `pnpm exec vitest run tests/ui/tailwind-architecture.test.ts` | 校验 CSS 文件白名单、入口引入顺序等架构约束 |
| `pnpm lint` | 分层与代码规范检查 |
| `pnpm check:dup` | 重复代码检查 |

注意：自动审查前请评估当前改动是否需要审查，不确定情况请询问。