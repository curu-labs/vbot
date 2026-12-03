import { useCallback, useEffect, useState } from 'react';
import { loadPersistedState, savePersistedState } from '@vcoder/ui/utils/persist';

const COMPACT_SIDEBAR_QUERY = '(max-width: 1024px)';

/** Narrow windows temporarily use the rail without changing the saved desktop layout. */
export function useDesktopSidebar() {
  const [preferredCollapsed, setPreferredCollapsed] = useState(
    () => loadPersistedState().sidebarCollapsed ?? false,
  );
  const [compact, setCompact] = useState(() => window.matchMedia(COMPACT_SIDEBAR_QUERY).matches);
  const [compactExpanded, setCompactExpanded] = useState(false);

  useEffect(() => {
    const media = window.matchMedia(COMPACT_SIDEBAR_QUERY);
    const onChange = () => {
      setCompact(media.matches);
      setCompactExpanded(false);
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    savePersistedState({ sidebarCollapsed: preferredCollapsed });
  }, [preferredCollapsed]);

  const toggle = useCallback(() => {
    if (compact) setCompactExpanded((expanded) => !expanded);
    else setPreferredCollapsed((collapsed) => !collapsed);
  }, [compact]);

  const expand = useCallback(() => {
    if (compact) setCompactExpanded(true);
    else setPreferredCollapsed(false);
  }, [compact]);

  const reset = useCallback(() => {
    setPreferredCollapsed(false);
    setCompactExpanded(false);
  }, []);

  return { collapsed: compact ? !compactExpanded : preferredCollapsed, toggle, expand, reset };
}
