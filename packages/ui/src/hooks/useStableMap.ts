import { useRef } from 'react';
import { shallow } from '../store/createStore';

/**
 * 内容不变时沿用上一次的 Map 引用。
 *
 * 消息流里的派生 Map（childToolCalls / agentRunByToolId）随 messages 每次 flush 重建，
 * 新引用会让所有 memo 行组件失效；这里按键集 + 值判等，内容没变就返回旧 Map。
 * 值默认用 shallow 比较（数组值按元素引用比较）。
 */
export function useStableMap<K, V>(
  next: Map<K, V>,
  valueEqual: (a: V, b: V) => boolean = shallow,
): Map<K, V> {
  const ref = useRef(next);
  const prev = ref.current;
  if (prev !== next && !mapsEqual(prev, next, valueEqual)) ref.current = next;
  return ref.current;
}

function mapsEqual<K, V>(a: Map<K, V>, b: Map<K, V>, valueEqual: (a: V, b: V) => boolean): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (!b.has(key) || !valueEqual(value, b.get(key) as V)) return false;
  }
  return true;
}
