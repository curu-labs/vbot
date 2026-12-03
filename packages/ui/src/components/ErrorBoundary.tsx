/**
 * Error Boundary Component
 * Catches rendering errors and displays a fallback UI with enhanced error reporting
 */

import { Component } from 'react';
import type { ReactNode, ErrorInfo } from 'react';
import { parseError, formatErrorForLogging } from '../utils/errorHandling';
import I18n from '../i18n';
import { TriangleExclamationPoint } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

const SECONDARY_BTN =
  'cursor-pointer rounded-sm border border-border bg-transparent px-2.5 py-1.5 text-base font-medium text-foreground transition-colors duration-75 hover:bg-muted';

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('VCoder UI Error:', error, errorInfo);
    this.setState({ errorInfo });

    // Log formatted error for debugging
    console.error('[ErrorBoundary]', formatErrorForLogging(error));
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
  };

  handleReload = () => {
    window.location.reload();
  };

  handleCopyError = () => {
    if (!this.state.error) return;

    const errorReport = [
      'VCoder Error Report',
      '==================',
      `Error: ${this.state.error.message}`,
      '',
      'Stack Trace:',
      this.state.error.stack || 'N/A',
      '',
      'Component Stack:',
      this.state.errorInfo?.componentStack || 'N/A',
      '',
      `User Agent: ${navigator.userAgent}`,
      `Timestamp: ${new Date().toISOString()}`,
    ].join('\n');

    navigator.clipboard.writeText(errorReport).then(() => {
      alert(I18n.t('ErrorBoundary.Copied'));
    });
  };

  render() {
    if (this.state.hasError) {
      const errorDetails = parseError(this.state.error);

      return (
        <div
          data-slot="error-boundary"
          className="flex min-h-screen items-center justify-center bg-background p-3 font-sans text-foreground"
        >
          <div data-slot="error-boundary-content" className="w-full max-w-[500px] text-center">
            <div
              data-slot="error-boundary-icon"
              className="mb-2.5 inline-flex text-destructive [&_svg]:size-8"
            >
              <TriangleExclamationPoint />
            </div>
            <h2 className="m-0 mb-2 text-[14px] font-semibold">{errorDetails.title}</h2>
            <p className="m-0 mb-3 leading-[1.45] opacity-88">{errorDetails.message}</p>

            <details
              data-slot="error-boundary-details"
              className="m-0 mb-3 overflow-hidden rounded-md border border-destructive/25 bg-destructive-subtle text-left"
            >
              <summary className="cursor-pointer bg-destructive/10 p-3 font-medium select-none hover:bg-destructive/15">
                {I18n.t('ErrorBoundary.ViewDetails')}
              </summary>
              <pre className="m-0 max-h-[150px] overflow-auto p-3 font-mono text-sm break-all whitespace-pre-wrap">
                {this.state.error?.message}
              </pre>
              {this.state.error?.stack && (
                <pre
                  data-slot="error-boundary-stack"
                  className="m-0 max-h-[150px] overflow-auto border-t border-destructive/25 p-3 font-mono text-sm break-all whitespace-pre-wrap opacity-70"
                >
                  {this.state.error.stack}
                </pre>
              )}
            </details>

            <div data-slot="error-boundary-actions" className="flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                data-slot="error-boundary-retry"
                className="cursor-pointer rounded-sm border-0 bg-primary px-2.5 py-1.5 text-base font-medium text-primary-foreground transition-colors duration-75 hover:brightness-110"
                onClick={this.handleReset}
              >
                {I18n.t('ErrorBoundary.TryAgain')}
              </button>
              <button
                type="button"
                data-slot="error-boundary-reload"
                className={SECONDARY_BTN}
                onClick={this.handleReload}
              >
                {I18n.t('ErrorBoundary.Refresh') || 'Reload Page'}
              </button>
              <button
                type="button"
                data-slot="error-boundary-copy"
                className={SECONDARY_BTN}
                onClick={this.handleCopyError}
              >
                {I18n.t('ErrorBoundary.CopyReport')}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
