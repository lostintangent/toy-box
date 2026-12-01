import type { SessionCatalog } from "./model";

export function createEmptySessionCatalog(): SessionCatalog {
  return {
    sessions: [],
    ownership: {},
  };
}
