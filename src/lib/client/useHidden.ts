import { useEffect, useState } from "react";

import { readHidden, REPOS_SWITCHED, saveHidden } from "./api";

/**
 * The repos switched off in this browser, and the call that replaces the list. Another tab can
 * replace it too: a tab the user returns to reads the list again and reloads the views.
 */
export function useHidden(initial: string[]): [string[], (repos: string[]) => void] {
  const [hidden, setHidden] = useState(initial);

  useEffect(() => {
    const refresh = () => {
      if (document.hidden) return;
      const saved = readHidden();
      if (saved.join() === hidden.join()) return;
      setHidden(saved);
      window.dispatchEvent(new Event(REPOS_SWITCHED));
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [hidden]);

  const save = (repos: string[]) => {
    setHidden(repos);
    saveHidden(repos);
  };
  return [hidden, save];
}
