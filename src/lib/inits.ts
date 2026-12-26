import { resolve } from "node:path";

import type { ConfigStore } from "./pacts/config";
import type { Services } from "./pacts/services";

import { startTimer } from "./gates/timer/node";
import { loadConfig, saveConfig } from "./links/config/file";
import { Db } from "./links/db/sqlite";
import { createGithubClient, getToken } from "./links/forge/github/client";
import { GithubForge } from "./links/forge/github/forge";
import { createGitlabClient, getAccess } from "./links/forge/gitlab/client";
import { GitlabForge } from "./links/forge/gitlab/forge";
import { ConfigKeeper } from "./mills/config";
import { Syncer } from "./mills/sync";
import { Views } from "./mills/views";

export interface App {
  /** The services of a request whose browser switched the `hidden` repos off. */
  services(hidden: string[]): Services;
  stop(): void;
}

const registry = globalThis as { landschaftApp?: App };

/** One DB handle, forge and sync scheduler per process, surviving Vite HMR re-evaluation. */
export function getApp(): App {
  if (!registry.landschaftApp) {
    const configFile = resolve(process.env.LANDSCHAFT_CONFIG ?? "landschaft.config.json");
    const db = new Db(process.env.LANDSCHAFT_DB ?? "landschaft.db");
    const config: ConfigStore = {
      load: () => loadConfig(configFile),
      save: (raw) => saveConfig(raw, configFile),
    };
    const forges = {
      github: new GithubForge(createGithubClient(getToken)),
      gitlab: new GitlabForge(createGitlabClient(getAccess)),
    };
    const syncer = new Syncer({ db, forges, config: config.load });
    const stopTimer = startTimer(syncer);
    const keeper = new ConfigKeeper(config, syncer);
    const viewDeps = {
      config: config.load,
      store: db,
      syncer,
      viewer: () => syncer.viewer().catch(() => null),
    };
    registry.landschaftApp = {
      services: (hidden) => ({
        config: keeper,
        sync: syncer,
        views: new Views(viewDeps, hidden),
      }),
      stop() {
        stopTimer();
        db.close();
        registry.landschaftApp = undefined;
      },
    };
  }
  return registry.landschaftApp;
}
