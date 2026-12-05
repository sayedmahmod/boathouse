"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

/** Runs `create` once when the page is opened with `?new=1` (the top bar's "New" menu). */
export function useCreateOnNew(create: () => Promise<void>) {
  const params = useSearchParams();
  const wantsNew = params.get("new") === "1";
  const handled = useRef(false);
  const latest = useRef(create);
  useEffect(() => {
    latest.current = create;
  });
  useEffect(() => {
    if (!wantsNew || handled.current) return;
    handled.current = true;
    void latest.current();
  }, [wantsNew]);
}
