import { useRef, useSyncExternalStore } from 'react';

type Listener = () => void;

type SetState<TState extends object> = (
    partial: Partial<TState> | ((state: TState) => Partial<TState>)
) => void;

type GetState<TState extends object> = () => TState;

export type EqualityFn<T> = (a: T, b: T) => boolean;

export type StoreHook<TState extends object> = {
    /** 订阅整个 store：任一字段变化都会重渲染。高频更新的组件请改用 selector 形式。 */
    (): TState;
    /**
     * 只订阅 selector 的结果：按 equalityFn（缺省 Object.is）判等，相等则不重渲染。
     * selector 返回新对象/数组时传 `shallow`。
     */
    <U>(selector: (state: TState) => U, equalityFn?: EqualityFn<U>): U;
    getState: GetState<TState>;
    setState: SetState<TState>;
    subscribe: (listener: Listener) => () => void;
};

/** 浅比较：同引用，或键集相同且各键值 Object.is 相等（数组按下标）。 */
export function shallow<T>(a: T, b: T): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA);
    if (keysA.length !== Object.keys(recB).length) return false;
    for (const key of keysA) {
        if (!Object.prototype.hasOwnProperty.call(recB, key) || !Object.is(recA[key], recB[key])) {
            return false;
        }
    }
    return true;
}

export function create<TState extends object>(
    initializer: (set: SetState<TState>, get: GetState<TState>) => TState
): StoreHook<TState> {
    let state: TState;
    const listeners = new Set<Listener>();

    const getState: GetState<TState> = () => state;

    const setState: SetState<TState> = (partial) => {
        const patch = typeof partial === 'function' ? partial(state) : partial;
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
    };

    const subscribe = (listener: Listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    };

    state = initializer(setState, getState);

    function useStore<U>(selector?: (state: TState) => U, equalityFn: EqualityFn<U> = Object.is): U | TState {
        // 缓存上次的 state 与选择结果：state 未变直接复用；state 变了但结果判等时
        // 返回旧引用，useSyncExternalStore 据此跳过重渲染（同 zustand useStoreWithEqualityFn）。
        const cache = useRef<{ state: TState; selector: (state: TState) => U; selected: U } | null>(null);
        const getSnapshot = (): U | TState => {
            const current = getState();
            if (!selector) return current;
            const prev = cache.current;
            // selector 闭包可能捕获了 props：selector 换了就重算，不复用旧结果。
            const next = prev && prev.state === current && prev.selector === selector
                ? prev.selected
                : selector(current);
            const selected = prev && equalityFn(prev.selected, next) ? prev.selected : next;
            cache.current = { state: current, selector, selected };
            return selected;
        };
        return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    }

    const hook = useStore as StoreHook<TState>;
    hook.getState = getState;
    hook.setState = setState;
    hook.subscribe = subscribe;

    return hook;
}
