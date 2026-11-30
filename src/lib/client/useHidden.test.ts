// @vitest-environment happy-dom
import { act } from "react";

import { renderHook } from "../__fixtures__/renderHook";
import { hiddenReposCookie } from "../pacts/web";
import { readHiddenCookie, REPOS_SWITCHED, saveHidden } from "./api";
import { useHidden } from "./useHidden";

const { result, render } = renderHook(useHidden);

/** Another tab saves `repos` as switched off, then the user returns to this tab. */
const returnAfter = (repos: string[]) =>
  act(async () => {
    document.cookie = hiddenReposCookie(repos);
    document.dispatchEvent(new Event("visibilitychange"));
  });

describe("useHidden", () => {
  const switched = vi.fn<() => void>();

  beforeEach(() => {
    saveHidden([]);
    switched.mockClear();
    window.addEventListener(REPOS_SWITCHED, switched);
    onTestFinished(() => window.removeEventListener(REPOS_SWITCHED, switched));
  });

  it("shows a switch made in another tab and reloads the views", async () => {
    await render([]);
    await returnAfter(["acme/x"]);
    expect(result.current[0]).toEqual(["acme/x"]);
    expect(switched).toHaveBeenCalledTimes(1);
  });

  it("keeps the other tab's switch when the user switches a repo here", async () => {
    await render([]);
    await returnAfter(["acme/x"]);
    await act(async () => result.current[1]([...result.current[0], "acme/y"]));
    expect(readHiddenCookie()).toBe("acme/x,acme/y");
  });

  it("shows a switch made after the server rendered the page", async () => {
    document.cookie = hiddenReposCookie(["acme/x"]);
    await render([]);
    expect(result.current[0]).toEqual(["acme/x"]);
  });
});
