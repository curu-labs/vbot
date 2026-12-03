"use client"

import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { cn } from "../../lib/utils"
import { Search } from "lucide-react"

interface CommandContextValue {
  search: string
  setSearch: (value: string) => void
  selectedIndex: number
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>
  itemCount: number
  onSelectIndex?: (index: number) => void
}

const CommandContext = React.createContext<CommandContextValue | null>(null)

export function useCommandContext() {
  return React.useContext(CommandContext)
}

export interface CommandProps extends Omit<React.ComponentProps<"div">, "onSelect"> {
  value?: string
  onValueChange?: (search: string) => void
  selectedIndex?: number
  onSelectedIndexChange?: React.Dispatch<React.SetStateAction<number>>
  itemCount?: number
  onSelectIndex?: (index: number) => void
}

function Command({
  className,
  value,
  onValueChange,
  selectedIndex: controlledIndex,
  onSelectedIndexChange,
  itemCount = 0,
  onSelectIndex,
  onKeyDown,
  children,
  ...props
}: CommandProps) {
  const [internalSearch, setInternalSearch] = React.useState("")
  const [internalIndex, setInternalIndex] = React.useState(0)

  const search = value ?? internalSearch
  const setSearch = onValueChange ?? setInternalSearch
  const selectedIndex = controlledIndex ?? internalIndex
  const setSelectedIndex = onSelectedIndexChange ?? setInternalIndex

  const ctx = React.useMemo<CommandContextValue>(
    () => ({
      search,
      setSearch,
      selectedIndex,
      setSelectedIndex,
      itemCount,
      onSelectIndex,
    }),
    [search, setSearch, selectedIndex, setSelectedIndex, itemCount, onSelectIndex]
  )

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e)
    if (e.defaultPrevented) return
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setSelectedIndex((prev) => (itemCount > 0 ? (prev + 1) % itemCount : 0))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setSelectedIndex((prev) =>
        itemCount > 0 ? (prev - 1 + itemCount) % itemCount : 0
      )
    } else if (e.key === "Enter" && itemCount > 0) {
      e.preventDefault()
      onSelectIndex?.(selectedIndex)
    }
  }

  return (
    <CommandContext.Provider value={ctx}>
      <div
        data-slot="command"
        className={cn("flex h-full w-full flex-col overflow-hidden", className)}
        onKeyDown={handleKeyDown}
        {...props}
      >
        {children}
      </div>
    </CommandContext.Provider>
  )
}

export interface CommandDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  label?: string
  backdropClassName?: string
  backdropTestId?: string
  className?: string
  portal?: boolean
  container?: DialogPrimitive.Portal.Props["container"]
  children: React.ReactNode
}

function CommandDialog({
  open,
  onOpenChange,
  label = "Command Palette",
  backdropClassName,
  backdropTestId,
  className,
  portal = false,
  container,
  children,
}: CommandDialogProps) {
  const [inlineContainer, setInlineContainer] =
    React.useState<HTMLDivElement | null>(null)

  if (!open) return null

  const content = (
    <DialogPrimitive.Backdrop
      data-slot="command-backdrop"
      data-testid={backdropTestId}
      className={cn(
        "fixed inset-0 z-50 bg-black/50 backdrop-blur-[4px]",
        backdropClassName
      )}
      onClick={() => onOpenChange(false)}
    >
      <DialogPrimitive.Popup
        data-slot="command-dialog"
        aria-label={label}
        className={cn("outline-none", className)}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Backdrop>
  )

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen) => onOpenChange(nextOpen)}
    >
      {portal ? (
        <DialogPrimitive.Portal container={container}>
          {content}
        </DialogPrimitive.Portal>
      ) : (
        <div ref={setInlineContainer} data-slot="command-inline-host">
          {inlineContainer && (
            <DialogPrimitive.Portal container={inlineContainer}>
              {content}
            </DialogPrimitive.Portal>
          )}
        </div>
      )}
    </DialogPrimitive.Root>
  )
}

function CommandInput({
  className,
  wrapperClassName,
  showEscBadge = true,
  onClose,
  onKeyDown,
  ...props
}: React.ComponentProps<"input"> & {
  wrapperClassName?: string
  showEscBadge?: boolean
  onClose?: () => void
}) {
  const ctx = useCommandContext()
  return (
    <div
      data-slot="command-input-wrapper"
      className={cn(
        "flex items-center gap-2 border-b border-border px-3",
        wrapperClassName
      )}
    >
      <Search />
      <input
        data-slot="command-input"
        type="text"
        className={cn(
          "flex h-9 w-full bg-transparent py-2 text-base text-foreground placeholder:text-muted-foreground outline-none disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        value={props.value ?? ctx?.search ?? ""}
        onChange={(e) => {
          props.onChange?.(e)
          ctx?.setSearch(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && onClose) {
            e.preventDefault()
            onClose()
            return
          }
          onKeyDown?.(e)
        }}
        {...props}
      />
      {showEscBadge && (
        <kbd
          data-slot="command-esc"
          className="pointer-events-none ml-auto inline-flex h-5 items-center rounded-sm border border-border bg-muted px-1.5 font-mono text-2xs text-muted-foreground select-none"
        >
          ESC
        </kbd>
      )}
    </div>
  )
}

function CommandList({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="command-list"
      role="listbox"
      className={cn("overflow-x-hidden overflow-y-auto", className)}
      {...props}
    />
  )
}

function CommandEmpty({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="command-empty"
      className={cn("py-6 text-center text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

function CommandGroup({
  className,
  heading,
  headingClassName,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  heading?: React.ReactNode
  headingClassName?: string
}) {
  return (
    <div
      data-slot="command-group"
      role="group"
      className={cn("overflow-hidden p-1 text-foreground", className)}
      {...props}
    >
      {heading && (
        <div
          data-slot="command-group-heading"
          className={cn(
            "px-2 py-1.5 text-xs font-medium text-muted-foreground",
            headingClassName
          )}
        >
          {heading}
        </div>
      )}
      {children}
    </div>
  )
}

function CommandItem({
  className,
  selected = false,
  onSelect,
  onClick,
  ...props
}: Omit<React.ComponentProps<"button">, "onSelect"> & {
  selected?: boolean
  onSelect?: () => void
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      data-slot="command-item"
      data-selected={selected ? "true" : undefined}
      className={cn(
        "relative flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none select-none hover:bg-accent hover:text-accent-foreground data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground disabled:pointer-events-none disabled:opacity-50",
        className
      )}
      onClick={(e) => {
        onClick?.(e)
        onSelect?.()
      }}
      {...props}
    />
  )
}

function CommandShortcut({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="command-shortcut"
      className={cn(
        "ml-auto font-mono text-xs tracking-widest text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandSeparator({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="command-separator"
      role="separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
}
