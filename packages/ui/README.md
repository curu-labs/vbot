# @vcoder/ui

VCoder 的共享前端 UI 包，供 VSCode 插件与 Desktop 使用。源码直接导出（`main` 指向 `src/index.ts`），无独立构建步骤。

## 技术栈
- 前端框架：React 19
- 样式：Tailwind CSS v4
- 组件库：shadcn（`base-nova` 风格，基于 `@base-ui/react`）
- 图标：Lucide
- 状态管理：Zustand
- Markdown渲染：Streamdown
n
## 目录结构
```
packages/ui
├── components.json        # shadcn 配置
├── package.json
├── tsconfig.json
└── src
    ├── index.ts           # 包入口
    ├── components/        # UI 组件（基础组件 + 业务组件）
    │   ├── icons/         # 自定义 SVG 图标组件
    ├── chat/              # 聊天相关逻辑
    ├── store/             # Zustand 状态
    ├── context/           # React Context
    ├── hooks/             # 自定义 hooks
    ├── bridge.ts          # 宿主通信接口
    ├── hostMessageBus.ts  # 宿主消息总线
    ├── hostQueries.ts     # 宿主查询
    ├── i18n/              # 国际化
    ├── styles/            # 全局样式
    ├── lib/               # 工具库（含 cn）
    ├── utils/             # 工具函数
    ├── assets/            # 静态资源
    └── types.ts           # 公共类型
```


## 使用
```ts
import { ... } from '@vcoder/ui';           // 入口：src/index.ts

// 引用components、hooks、lib、styles 等推荐 子路径：src/* 方式
import { ... } from '@vcoder/ui/components/xxx'; // 组件
import { ... } from '@vcoder/ui/hooks/xxx'; // hook
import { ... } from '@vcoder/ui/lib/xxx'; // lib
import { ... } from '@vcoder/ui/style/xxx'; // 样式
```

## 组件
组件位于 `src/components/`，目前分为基础组件和业务组件两类。

### 基础组件
文件名 kebab-case，基于 shadcn（`@base-ui/react`）实现，不含业务逻辑。

- 优先使用 shadcn 原生实现，新增时通过 shadcn CLI 添加。
- 如果 shadcn 无法覆盖，自定义基础组件也建议基于 shadcn 或 base-ui 实现。

### 业务组件
文件名 PascalCase，与 VCoder 的会话、权限、工具等场景绑定。

注：由于历史架构原因，业务组件目前与基础组件同在 `components` 文件夹中，靠文件名风格区分（基础组件 kebab-case，业务组件 PascalCase）。后续计划将业务组件拆分出去，`components` 只保留基础组件，保持目录干净。在此之前：
- 新增业务组件不要继续放入 `components`，应放在 `components` 之外的业务目录（如 `chat/`），避免增加迁移成本。
- 必须放入时，严格按命名约定命名，便于后续按文件名批量迁移。

## 图标

默认使用 **Lucide**（`lucide-react`）提供的图标，与 shadcn 基础组件保持一致。

**自定义图标**：Lucide 无法满足时，才新增自定义图标。图标统一放在 `src/components/icons/`。以下两种方式均可使用，不做强制限制，可按需选择（下文以 `example-icon.tsx` 为例）：

| 方式 | 推荐场景 | props 类型 |
| --- | --- | --- |
| `createLucideIcon` 扩展 | 线条（stroke）风格，需与 Lucide 视觉一致 | `LucideProps` |
| 自定义 SVG 组件 | 填充或多色图标，如模型品牌 logo | `IconSvgProps`（`SVGProps<SVGSVGElement>` + `size`，见 `./type`） |

### 方式一：扩展 Lucide

使用 `lucide-react` 导出的 `createLucideIcon` 工厂函数注册。图形元素按 24x24 viewBox 绘制。

```tsx
import { createLucideIcon } from "lucide-react";

// 第二个参数为 SVG 子元素数组：[标签名, 属性对象]，key 在同一图标内需唯一
export const ExampleIcon = createLucideIcon("ExampleIcon", [
  ["path", { d: "M8.5 11.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z", key: "1" }],
]);
```

### 方式二：自定义 SVG 组件

使用 `currentColor` 继承文字颜色，默认尺寸 16，`viewBox` 以设计稿为准。

```tsx
import type { IconSvgProps } from "./type";

export const ExampleIcon = ({ size = 16, width, height, ...props }: IconSvgProps) => (
  <svg
    viewBox="0 0 1024 1024"
    fill="currentColor"
    width={width ?? size}
    height={height ?? size}
    aria-hidden="true"
    {...props}
  >
    <path d="..." />
  </svg>
);
```

### 导出与使用

在 `src/components/icons/index.tsx` 中统一导出：

```tsx
export * from "./example-icon";
```

使用时从 icons 入口引入：

```tsx
import { ExampleIcon } from "../components/icons"; // 按实际相对路径引入

<ExampleIcon className="size-4" />
```

> 注意：
> 1. 文件名使用 kebab-case，组件名使用 PascalCase 并以 `Icon` 结尾。
> 2. 通常一个文件定义一个图标，也可以定义同一类图标。
> 3. 两种自定义方式都可使用，不做强制限制。
> 4. 尽量不要在组件代码中内联 SVG，除非该图标为一次性的

