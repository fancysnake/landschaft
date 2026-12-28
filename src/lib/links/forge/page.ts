import type { PageOptions } from "../../pacts/forge";

/** Where a GraphQL connection's page ends. */
export interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

/** A page with the cursor its next page starts after. */
export type Cursored<P> = P & Pick<PageInfo, "endCursor">;

/** Page options with the cursor the page starts after. */
export type CursorOptions = PageOptions & { after: string | null };

/** Every page of a cursor-paged query, each fetched when the caller asks for it. */
export async function* paged<P extends PageInfo>(
  fetchPage: (after: string | null) => Promise<P>,
): AsyncGenerator<Omit<P, "endCursor">> {
  let after: string | null = null;
  do {
    const { endCursor, ...page } = await fetchPage(after);
    yield page;
    after = page.hasNextPage ? endCursor : null;
  } while (after);
}
