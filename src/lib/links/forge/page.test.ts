import { describe, expect, it, vi } from "vitest";

import { paged } from "./page";

/** A fetch of `count` pages, the cursor of page n being `c<n>`. */
const fetchOf = (count: number) =>
  vi.fn(async (after: string | null) => {
    const index = after === null ? 1 : Number(after.slice(1)) + 1;
    return { index, hasNextPage: index < count, endCursor: `c${index}` };
  });

describe("paged", () => {
  it("fetches each page after the cursor of the one before, up to the last", async () => {
    const fetchPage = fetchOf(3);

    await expect(Array.fromAsync(paged(fetchPage))).resolves.toEqual([
      { index: 1, hasNextPage: true },
      { index: 2, hasNextPage: true },
      { index: 3, hasNextPage: false },
    ]);

    expect(fetchPage.mock.calls).toEqual([[null], ["c1"], ["c2"]]);
  });

  it("fetches no page the caller does not ask for", async () => {
    const fetchPage = fetchOf(3);

    for await (const page of paged(fetchPage)) if (page.index === 2) break;

    expect(fetchPage).toHaveBeenCalledTimes(2);
  });
});
