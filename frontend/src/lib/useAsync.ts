"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

/** Run an async loader on mount (and whenever `deps` change), with a manual
 *  `reload` for refresh buttons. Stale responses are discarded. */
export function useAsync<T>(
  loader: () => Promise<T>,
  deps: unknown[] = [],
): AsyncState<T> & { reload: () => void; setData: (value: T) => void } {
  const [state, setState] = useState<AsyncState<T>>({ data: null, error: null, loading: true });
  const generation = useRef(0);
  const loaderRef = useRef(loader);
  useLayoutEffect(() => {
    loaderRef.current = loader;
  });

  const load = useCallback(() => {
    const current = ++generation.current;
    loaderRef.current()
      .then((data) => {
        if (current === generation.current) setState({ data, error: null, loading: false });
      })
      .catch((err: unknown) => {
        if (current === generation.current) {
          setState({ data: null, error: err instanceof Error ? err.message : String(err), loading: false });
        }
      });
  }, []);

  // A deps change means the current data belongs to the previous key: flag the
  // reload during render (React's "adjust state on prop change" pattern) rather
  // than in an effect, so the stale view never paints as settled.
  const depsKey = JSON.stringify(deps);
  const [loadedKey, setLoadedKey] = useState(depsKey);
  if (loadedKey !== depsKey) {
    setLoadedKey(depsKey);
    setState((prev) => ({ ...prev, loading: true, error: null }));
  }

  useEffect(() => {
    load();
    const gen = generation;
    return () => {
      // Invalidate in-flight responses for the old deps.
      gen.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depsKey]);

  const reload = useCallback(() => {
    setState((prev) => ({ ...prev, loading: true, error: null }));
    load();
  }, [load]);

  const setData = useCallback((value: T) => setState({ data: value, error: null, loading: false }), []);

  return { ...state, reload, setData };
}

/** Poll a loader on an interval — used for running queries and job runs. */
export function useInterval(callback: () => void, delayMs: number | null) {
  const saved = useRef(callback);
  useLayoutEffect(() => {
    saved.current = callback;
  });

  useEffect(() => {
    if (delayMs === null) return;
    const id = setInterval(() => saved.current(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);
}
