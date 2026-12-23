declare namespace App {
  interface Locals {
    /** The repos that the request's browser switched off. */
    hidden: string[];
    services: import("./lib/pacts/services").Services;
  }
}
