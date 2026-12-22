import {useCallback, useLayoutEffect, useRef} from "react";

/**
 * A callback with a fixed identity that always runs its latest version, so
 * memoized views do not re-render when unrelated state changes.
 */
export function useEvent<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
  const ref = useRef(handler);
  useLayoutEffect(() => {
    ref.current = handler;
  });
  return useCallback((...args: A) => ref.current(...args), []);
}
