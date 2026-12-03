/**
 * useThemeMode Hook
 * 以 body 上的主题类名为唯一信号（插件端由 VSCode 注入 vscode-light/vscode-dark/…，
 * 桌面端由 preload 注入 light/dark），MutationObserver 监听变化。
 */

import { useState, useEffect } from 'react';

export type ThemeMode = 'light' | 'dark';

function getModeFromBodyClass(classList: DOMTokenList): ThemeMode {
    if (classList.contains('light') || classList.contains('vscode-light') || classList.contains('vscode-high-contrast-light')) {
        return 'light';
    }
    return 'dark';
}

export function useThemeMode(): ThemeMode {
    const [mode, setMode] = useState<ThemeMode>(() => getModeFromBodyClass(document.body.classList));

    useEffect(() => {
        const observer = new MutationObserver(() => {
            // setState 对相同值会自动跳过渲染
            setMode(getModeFromBodyClass(document.body.classList));
        });
        observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        return () => observer.disconnect();
    }, []);

    return mode;
}
