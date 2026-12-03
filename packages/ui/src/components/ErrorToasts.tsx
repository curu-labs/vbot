/**
 * ErrorToasts —— 把 store 里的错误状态接到已挂载的 Toaster。
 *
 * 背景：recoverable 错误（模型请求失败、compact 失败、会话忙等）此前在 UI 上
 * 完全不渲染（App 只内联展示 non-recoverable），用户只能看到回合"无声结束"。
 * 这里统一兜底：recoverable → toast；non-recoverable 仍由 App 的内联 ErrorLine
 * 呈现，本组件不重复提示。CONNECTION_LOST 由 WorkingIndicator 的重连态覆盖，跳过。
 */
import { useEffect, useRef } from 'react';
import { useStore } from '../store/useStore';
import { toast } from './toast';
import { errorPresentation } from '../utils/errorPresentation';
import { postMessage } from '../bridge';
import I18n from '../i18n';

export function ErrorToasts() {
    const error = useStore((s) => s.error);
    const registryError = useStore((s) => s.registryError);
    const lastErrorKeyRef = useRef<string | null>(null);
    const lastRegistryErrorRef = useRef<string | null>(null);

    useEffect(() => {
        if (!error) {
            lastErrorKeyRef.current = null;
            return;
        }
        if (!error.recoverable || error.code === 'CONNECTION_LOST' || error.code === 'MODEL_ERROR') return;
        // 同一错误连发（自动重试/重连）只提示一次，避免刷屏。
        const key = `${error.code}|${error.message}`;
        if (key === lastErrorKeyRef.current) return;
        lastErrorKeyRef.current = key;

        const { titleKey, toastType } = errorPresentation(error.code);
        const title = I18n.t(`Error.${titleKey}`);
        if (toastType === 'warning') {
            toast.add({ type: 'warning', title, description: error.message, timeout: 4000 });
        } else {
            const command = error.action?.command;
            // 错误不自动消失（timeout: 0）；点击 action 后关闭。
            const id: string = toast.add({
                type: 'error',
                title,
                description: error.message,
                timeout: 0,
                actionProps: error.action
                    ? {
                          children: error.action.label,
                          onClick: () => {
                              postMessage({ type: 'executeCommand', command: command! });
                              toast.close(id);
                          },
                      }
                    : undefined,
            });
        }
    }, [error]);

    useEffect(() => {
        if (!registryError || registryError === lastRegistryErrorRef.current) return;
        lastRegistryErrorRef.current = registryError;
        toast.add({
            type: 'warning',
            title: I18n.t('Error.PluginRegistryFailed'),
            description: registryError,
            timeout: 4000,
        });
    }, [registryError]);

    return null;
}
