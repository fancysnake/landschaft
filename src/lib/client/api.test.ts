// @vitest-environment happy-dom
import { hiddenReposCookie } from "../pacts/web";
import { REPOS_SWITCHED, saveHidden } from "./api";

/** Another tab saves `repos` as switched off, then the user returns to this tab. */
const returnAfter = (repos: string[]) => {
  document.cookie = hiddenReposCookie(repos);
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("a switch made in another tab", () => {
  const switched = vi.fn<() => void>();

  beforeEach(() => {
    saveHidden([]);
    switched.mockClear();
    window.addEventListener(REPOS_SWITCHED, switched);
    onTestFinished(() => window.removeEventListener(REPOS_SWITCHED, switched));
  });

  it("reloads the views once, with no repo chips mounted", () => {
    returnAfter(["acme/x"]);
    returnAfter(["acme/x"]);
    expect(switched).toHaveBeenCalledTimes(1);
  });

  it("leaves the views alone when only this tab switched a repo", () => {
    saveHidden(["acme/x"]);
    switched.mockClear();
    returnAfter(["acme/x"]);
    expect(switched).not.toHaveBeenCalled();
  });
});
