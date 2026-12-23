import type { MiddlewareHandler } from "astro";

import { getApp } from "./lib/inits";
import { hiddenRepos } from "./lib/pacts/web";

/**
 * Boots the DB, GitHub client and sync scheduler on the first request (idempotent). Reads the
 * switched-off repos cookie, the one place that does. Every request keeps the background sync
 * from pausing.
 */
export const onRequest: MiddlewareHandler = (context, next) => {
  context.locals.hidden = hiddenRepos(context.cookies);
  context.locals.services = getApp().services(context.locals.hidden);
  context.locals.services.sync.noteRequest();
  return next();
};
