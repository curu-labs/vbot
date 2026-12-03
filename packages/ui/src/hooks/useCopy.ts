import { useState, useRef } from 'react';

export default function useCopy(duration = 2000): {copied: boolean, copyToClipboard: (text: string) => void} {
    const [copied, setCopied] = useState(false);
    const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // 复制文本
    // const copyToClipboard = async (text: string) => {
    //     try {
    //         await navigator.clipboard.writeText(text);
    //         setCopied(true);
    //         if (copyTimeoutRef.current) {
    //             clearTimeout(copyTimeoutRef.current);
    //         }
    //         copyTimeoutRef.current = setTimeout(() => {
    //             setCopied(false);
    //             copyTimeoutRef.current = null;
    //         }, duration);
    //     } catch (err) {
    //         console.error('Failed to copy:', err);
    //     }
    // }

    const copyToClipboard = async (text: string) => {
        let copiedViaClipboard = false;
        if (navigator.clipboard && navigator.clipboard.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                copiedViaClipboard = true;
            } catch {
                copiedViaClipboard = false;
            }
        }
        if (!copiedViaClipboard) {
            const textArea = document.createElement('textarea');
            textArea.value = text;
            textArea.style.position = 'fixed';
            textArea.style.opacity = '0';
            document.body.appendChild(textArea);
            textArea.select();
            try {
                document.execCommand('copy');
            } catch (err) {
                console.error('无法复制', err);
            }
            document.body.removeChild(textArea);
        }

        setCopied(true);
        if (copyTimeoutRef.current) {
            clearTimeout(copyTimeoutRef.current);
        }
        copyTimeoutRef.current = setTimeout(() => {
            setCopied(false);
            copyTimeoutRef.current = null;
        }, duration);
    };

    return {copied, copyToClipboard};
}