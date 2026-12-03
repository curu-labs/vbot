/**
 * 旧版组件出口（V1 UI 删除后仍在消费的项）：
 * ErrorBoundary / MarkdownContent / PermissionRulesPanel / Icon / MermaidBlock / FilePath。
 */

// === 图标 ===
export * from './icons';

// === 展示组件 ===
export { MarkdownContent } from './MarkdownContent';

// === 工具组件 ===
export { ErrorBoundary } from './ErrorBoundary';

// === Base UI / 标准原子组件 ===
export * from './button';
export * from './dialog';
export * from './hover-card';
export * from './tabs';
export * from './popover';
export * from './collapsible';
export * from './separator';
export * from './command';
export * from './attachment';
export * from './message';
export * from './message-scroller';
export * from './virtual-list';
