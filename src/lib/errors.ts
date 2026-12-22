/** Text of an error from the backend (a plain string) or from the browser. */
export const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** "1 song", "2 songs" */
export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
