import { useMemo, useSyncExternalStore } from "react";

import { parseHiddenRepos } from "../pacts/web";
import { readHiddenCookie, REPOS_SWITCHED, saveHidden } from "./api";

const subscribe = (onSwitch: () => void) => {
  window.addEventListener(REPOS_SWITCHED, onSwitch);
  return () => window.removeEventListener(REPOS_SWITCHED, onSwitch);
};

/**
 * The repos switched off in this browser, and the call that replaces the list. The server render
 * and hydration use `initial`; the cookie decides from then on.
 */
export function useHidden(initial: string[]): [string[], (repos: string[]) => void] {
  const cookie = useSyncExternalStore(subscribe, readHiddenCookie, () => initial.join(","));
  const hidden = useMemo(() => parseHiddenRepos(cookie), [cookie]);
  return [hidden, saveHidden];
}
