import { useState } from 'react';
import type { ChatMessage } from '../../store/slices/types';

export interface TurnNavEntry {
    message: ChatMessage;
    /** 该轮助手回复的摘要文本 */
    reply: string;
}

function firstLine(text: string) {
    return text.trim().split('\n')[0] ?? '';
}

export function TurnNav({
    turns,
    currentMessageId,
    onSelectMessage,
}: {
    turns: TurnNavEntry[];
    currentMessageId: string | null;
    onSelectMessage: (messageId: string) => void;
}) {
    const [hoverId, setHoverId] = useState<string | null>(null);
    if (turns.length === 0) return null;

    return (
        <nav
            data-slot="turn-nav"
            className="absolute top-1/2 right-1 z-10 flex max-h-[min(400px,calc(100%-120px))] -translate-y-1/2 flex-col items-end"
            onMouseLeave={() => setHoverId(null)}
        >
            {turns.map(({ message, reply }) => (
                <div
                    key={message.id}
                    data-slot="turn-nav-item"
                    data-active={currentMessageId === message.id}
                    className="group/turn-item relative flex h-2.5 min-h-1 w-7 shrink cursor-pointer items-center justify-end"
                    onMouseEnter={() => setHoverId(message.id)}
                    onClick={() => onSelectMessage(message.id)}
                >
                    <span
                        data-slot="turn-nav-line"
                        className="h-[1.5px] w-4 rounded-[1px] bg-muted-foreground transition-[width,background-color] duration-150 group-hover/turn-item:w-5 group-hover/turn-item:bg-foreground group-data-[active=true]/turn-item:h-0.5 group-data-[active=true]/turn-item:w-5 group-data-[active=true]/turn-item:bg-primary"
                    />
                    {hoverId === message.id && (
                        <div
                            data-slot="turn-nav-card"
                            className="pointer-events-none absolute top-1/2 right-9 w-60 -translate-y-1/2 rounded-xl border border-border bg-secondary px-3 py-2.5 shadow-pop"
                        >
                            <div
                                data-slot="turn-nav-card-title"
                                className="truncate text-base leading-5 text-foreground"
                            >
                                {firstLine(message.content ?? '')}
                            </div>
                            {reply && (
                                <div
                                    data-slot="turn-nav-card-body"
                                    className="mt-1 line-clamp-3 text-sm leading-[18px] text-secondary-foreground"
                                >
                                    {reply}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            ))}
        </nav>
    );
}
