import { availableParallelism } from "node:os";

/** `n` pages, or as many as this machine has CPU threads: a render refuses more than that. */
export const upTo = (n: number): number => Math.min(n, availableParallelism());
