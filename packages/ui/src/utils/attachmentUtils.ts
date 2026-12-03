/**
 * Shared attachment & file reading utilities for Composer.
 */
import {
  SUPPORTED_ATTACHMENT_FILE_EXTS,
  SUPPORTED_ATTACHMENT_IMAGE_EXTS,
} from '@vcoder/shared';
import type { ComposerAttachment } from '../types';

export const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;
export const NON_IMAGE_ATTACHMENT_ACCEPT = SUPPORTED_ATTACHMENT_FILE_EXTS.join(',');
export const IMAGE_ATTACHMENT_ACCEPT = SUPPORTED_ATTACHMENT_IMAGE_EXTS.join(',');

export const isImageFileName = (name: string): boolean =>
  /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i.test(name.split(/[?#]/, 1)[0]);

export const isImageFile = (file: File): boolean =>
  file.type.startsWith('image/') || isImageFileName(file.name);

export const isImageAttachment = (attachment: ComposerAttachment): boolean =>
  attachment.type === 'image' ||
  attachment.content?.startsWith('data:image/') === true ||
  isImageFileName(attachment.name);

export function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

export function readAsDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function readAsBase64(blob: Blob): Promise<string> {
  const dataUrl = await readAsDataURL(blob);
  return String(dataUrl).replace(/^data:[^,]*,/, '');
}

/**
 * Downscale an oversized image file to fit within `maxBytes` (aligned with CLI imagePaste resize semantics):
 * progressively scale by 0.7x and re-encode as PNG up to 6 times, falling back to JPEG (0.85) if still oversized.
 */
export async function downscaleImageToFit(
  file: File,
  maxBytes: number,
): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file);
    let { width, height } = bitmap;
    for (let attempt = 0; attempt < 6; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width));
      canvas.height = Math.max(1, Math.round(height));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png'),
      );
      if (!blob) return null;
      if (blob.size <= maxBytes) return blob;
      width *= 0.7;
      height *= 0.7;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85),
    );
    return jpeg && jpeg.size <= maxBytes ? jpeg : null;
  } catch {
    return null;
  }
}
