import type { Adapters } from "./types";
import { realAdapters } from "./real";

let current: Adapters = realAdapters;

export function adapters(): Adapters {
  return current;
}

/** Swaps the external edges, used by tests and the dev simulate route. */
export function setAdapters(next: Adapters) {
  current = next;
}
