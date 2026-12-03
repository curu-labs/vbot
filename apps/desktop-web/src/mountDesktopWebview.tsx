import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from '@vcoder/ui/components/ErrorBoundary';
import { I18nProvider } from '@vcoder/ui/i18n/I18nProvider';
import { Toaster } from '@vcoder/ui/components/toast';
import I18n, { resolveLanguage } from '@vcoder/ui/i18n';
import App from './App.tsx';

export function mountDesktopWebview(): void {
    // Performance: mark UI start
    performance.mark('ui:start');

    // Initialize i18n before first render.
    // Desktop shell uses system locale or user preference.
    const vscodeDisplayLanguage = (globalThis as unknown as { __vscodeLanguage?: string })
        .__vscodeLanguage;
    const uiLanguage = (globalThis as unknown as { __vcoderUiLanguage?: string })
        .__vcoderUiLanguage;
    if (uiLanguage === 'en-US' || uiLanguage === 'zh-CN' || uiLanguage === 'auto') {
        I18n.init(resolveLanguage(vscodeDisplayLanguage, uiLanguage));
    } else {
        I18n.init(resolveLanguage(vscodeDisplayLanguage, 'auto'));
    }

    const root = createRoot(document.getElementById('root')!);

    root.render(
        <StrictMode>
            <I18nProvider>
                <Toaster>
                    <ErrorBoundary>
                        <App />
                    </ErrorBoundary>
                </Toaster>
            </I18nProvider>
        </StrictMode>,
    );
}
