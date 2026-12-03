/**
 * Change ledger 协议类型:Changes tab(编辑区改动台账)的宿主↔webview 数据形状。
 *
 * 语义:Changes tab 展示"当前会话 agent 触碰过的所有文件"的汇总,
 * 与审批模式无关。pending 只是 ledger 的一种状态,不再是全部。
 *
 * 快照消息属 HostToWebviewMessage 强类型联合变体（packages/shared/src/hostMessages.ts），
 * 生产侧由 packages/server/src/host/changeLedger.ts 维护，双宿主与 webview 统一消费。
 */

/** 条目状态:待审(仍可 accept/reject)/ 已落盘(含自动批准)/ 已回退到改动前。 */
export type ChangeLedgerStatus = 'pending' | 'applied' | 'reverted';

export interface ChangeLedgerEntry {
    sessionId: string;
    path: string;
    /** 与 FileChangeUpdate.type 对齐。 */
    changeType: 'created' | 'modified' | 'deleted';
    status: ChangeLedgerStatus;
    /** 累计行数统计(同一文件多次改动为各次之和,属近似值)。 */
    added: number;
    removed: number;
    /** 兼容桌面端字段别名 */
    linesAdded?: number;
    linesRemoved?: number;
    /** 首次记录时间(ms epoch)。 */
    timestamp: number;
    updatedAt?: number;
    /** false 表示原文快照缺失,不可回退。 */
    canRevert: boolean;
}

export interface ChangeLedgerSnapshotMessage {
    type: 'changeLedger';
    data: {
        /** 当前会话;无会话时为 null,entries 为空。 */
        sessionId: string | null;
        entries: ChangeLedgerEntry[];
    };
}
