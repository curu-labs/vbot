import { useMemo } from "react"

export interface FixedVirtualWindowOptions<T = unknown> {
  totalCount?: number
  items?: readonly T[]
  rowHeight: number
  scrollTop: number
  viewportHeight: number
  overscan?: number
  threshold?: number
}

export interface FixedVirtualWindowResult<T> {
  isVirtualized: boolean
  startIndex: number
  endIndex: number
  topSpacerHeight: number
  bottomSpacerHeight: number
  visibleItems: T[]
  slice: (items: readonly T[]) => T[]
}

/**
 * useFixedVirtualWindow —— 固定行高视口虚拟化计算原语（供 FileViewerPanel 代码/Diff 行与 DesktopFilesPane 目录树共用）。
 */
export function useFixedVirtualWindow<T = unknown>({
  totalCount: explicitTotalCount,
  items,
  rowHeight,
  scrollTop,
  viewportHeight,
  overscan = 20,
  threshold = 150,
}: FixedVirtualWindowOptions<T>): FixedVirtualWindowResult<T> {
  const totalCount = explicitTotalCount ?? items?.length ?? 0
  const isVirtualized = totalCount > threshold
  const startIndex = isVirtualized
    ? Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
    : 0
  const endIndex = isVirtualized
    ? Math.min(
        totalCount,
        Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan
      )
    : totalCount
  const topSpacerHeight = isVirtualized ? startIndex * rowHeight : 0
  const bottomSpacerHeight = isVirtualized
    ? Math.max(0, (totalCount - endIndex) * rowHeight)
    : 0

  return useMemo(
    () => ({
      isVirtualized,
      startIndex,
      endIndex,
      topSpacerHeight,
      bottomSpacerHeight,
      visibleItems: items
        ? isVirtualized
          ? items.slice(startIndex, endIndex)
          : (items as T[])
        : [],
      slice: (list: readonly T[]) =>
        isVirtualized ? list.slice(startIndex, endIndex) : (list as T[]),
    }),
    [
      isVirtualized,
      startIndex,
      endIndex,
      topSpacerHeight,
      bottomSpacerHeight,
      items,
    ]
  )
}
