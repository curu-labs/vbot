import React from 'react';
import { formatLineRange, type Attachment as AttachmentType } from '@vcoder/shared';
import { Attachment, AttachmentActions, AttachmentAction, AttachmentContent, AttachmentGroup, AttachmentTrigger } from '../components/attachment';
import { ExtFileIcon } from '../components/icons';
import { X, FolderOpen, FileImage, TerminalIcon } from 'lucide-react';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../components/hover-card';
import { cn } from '../lib/utils';
import { postMessage } from '../bridge';

const formatAttachmentSize = (bytes: number) =>
    bytes >= 1024 * 1024
        ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
        : bytes >= 1024
            ? `${(bytes / 1024).toFixed(1)} KB`
            : `${bytes} B`;

const resolveAttachmentLabel = (item: AttachmentType) =>
    item.name ?? item.path?.split(/[\\/]/).pop() ?? 'attachment';

export type AttachmentListItem = AttachmentType & { id: string };

export interface AttachmentListProps {
    className?: string;
    items?: AttachmentListItem[]
    onRemove?: (item: AttachmentListItem) => void;
};

type AttachmentItemProps = {
    className?: string;
    item: AttachmentType;
    onRemove?: () => void;
}

const mergedAttachmentCls = (className?: string) =>
    cn('flex-nowrap min-w-0 border-border text-xs bg-transparent', className);

const AttachmentItemActions: React.FC<{ onRemove?: () => void }> = ({ onRemove }) => {
    if (!onRemove) return null;
    return (
        <AttachmentActions>
            <AttachmentAction
                className="size-4 [&_svg:not([class*='size-'])]:size-3"
                variant='ghost'
                onClick={onRemove}
            >
                <X />
            </AttachmentAction>
        </AttachmentActions>
    );
};

const FolderAttachment: React.FC<AttachmentItemProps> = ({ item, onRemove, className }) => {
    const { path } = item;
    const label = resolveAttachmentLabel(item);

    const handleReveal = () => {
        if (!path) return;
        postMessage({ type: 'revealInExplorer', fsPath: path });
    };

    return (
        <Attachment
            data-type="folder"
            className={mergedAttachmentCls(className)}
            size='xs'
        >
            <FolderOpen size={12} />
            <AttachmentContent>
                <span>{label}</span>
            </AttachmentContent>
            <AttachmentItemActions onRemove={onRemove} />
            {path && <AttachmentTrigger aria-label="Reveal in Explorer" title={path} onClick={handleReveal} />}
        </Attachment>
    )
};

const TerminalAttachment: React.FC<AttachmentItemProps> = ({ item, onRemove, className }) => {
    const label = resolveAttachmentLabel(item);
    return (
        <Attachment
            data-type="terminal"
            className={mergedAttachmentCls(className)}
            size='xs'
        >
            <TerminalIcon size={12} />
            <AttachmentContent>
                <span>{label}</span>
            </AttachmentContent>
            <AttachmentItemActions onRemove={onRemove} />
        </Attachment>
    )
};

const FileAttachment: React.FC<AttachmentItemProps> = ({ className, item, onRemove }) => {
    const label = resolveAttachmentLabel(item);
    const ext = label.split('.').pop();
    const { path, lineRange } = item;

    const handleOpen = () => {
        if (!path) return;
        postMessage({
            type: 'openFile',
            path: path.replace(/#L\d+(?:-\d+)?$/, ''),
            lineRange: lineRange
                ? [lineRange.start, lineRange.end ?? lineRange.start]
                : undefined,
        });

        // TODO: 针对文件选择器上传文件附件，后续考虑 VSCode 中预览
    };

    return (
        <Attachment
            data-type={item.type}
            className={mergedAttachmentCls(className)}
            size='xs'
        >
            <ExtFileIcon ext={ext} size={12} />
            <AttachmentContent>
                <span>{label}</span>
                <span className='text-muted-foreground'>{formatLineRange(item.lineRange, ': ')}</span>
                {typeof item.sizeBytes === 'number' && (
                    <span data-slot="chat-attachment-size" className="ml-1 text-xs text-muted-foreground">
                        {formatAttachmentSize(item.sizeBytes)}
                    </span>
                )}
            </AttachmentContent>
            <AttachmentItemActions onRemove={onRemove} />
            {path && <AttachmentTrigger aria-label="Open file" title={path} onClick={handleOpen} />}
        </Attachment>
    )
};

const ImageAttachment: React.FC<AttachmentItemProps> = ({ className, item, onRemove }) => {
    const label = resolveAttachmentLabel(item);
    if (item.content) {
        const footerName = item.path ?? label;
        return (
            <HoverCard>
                <Attachment 
                    data-type="image"
                    className={mergedAttachmentCls(className)}
                    size='xs'
                >
                    <img className='size-4 aspect-square object-cover' width={16} src={item.content} alt={label} />
                    <AttachmentContent>
                        <span>{label}</span>
                    </AttachmentContent>
                    <AttachmentItemActions onRemove={onRemove} />
                    <HoverCardTrigger render={
                        <AttachmentTrigger aria-label="Preview image" />
                    } />
                </Attachment>
                <HoverCardContent
                    data-slot="chat-attachment-preview"
                    className="overflow-hidden rounded-xl border border-muted p-0 [&>img]:h-auto [&>img]:max-w-full"
                >
                    <img width={360} src={item.content} alt={label} />
                    {footerName && (
                        <div data-slot="chat-attachment-preview-footer" className="bg-muted p-2">
                            {footerName}
                        </div>
                    )}
                </HoverCardContent>
            </HoverCard>
        )
    }

    return (
        <Attachment 
            data-type="image"
            className={mergedAttachmentCls(className)}
            size='xs'
        >
            <FileImage size={12} />
            <AttachmentContent>
                <span>{label}</span>
            </AttachmentContent>
            <AttachmentItemActions onRemove={onRemove} />
        </Attachment>
    )
};

const AttachmentList: React.FC<AttachmentListProps> = ({
    className,
    items = [],
    onRemove
}) => {
    if (items.length === 0) {
        return null;
    }

    const renderItem = (item: AttachmentListItem) => {
        const handleRemove = onRemove && (() => {
            onRemove(item);
        });

        if (item.type === 'image' || item.content?.startsWith('data:image/')) {
            return <ImageAttachment key={item.id} item={item} onRemove={handleRemove} />;
        }

        switch (item.type) {
            case 'folder':
                return <FolderAttachment key={item.id} item={item} onRemove={handleRemove} />;
            case 'terminal':
                return <TerminalAttachment key={item.id} item={item} onRemove={handleRemove} />;
            case 'file':
            case 'selection':
                return <FileAttachment key={item.id} item={item} onRemove={handleRemove} />;
            default:
                return null;
        }
    };

    return (
        <AttachmentGroup className={cn(className)}>
            {items.map((item) => {
                return renderItem(item);
            })}
        </AttachmentGroup>
    );
};

export default AttachmentList;
