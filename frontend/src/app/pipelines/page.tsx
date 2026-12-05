"use client";

import { useRouter, useSearchParams } from "next/navigation";
import React, { Suspense, useEffect } from "react";

import { Spinner } from "@/components/ui";

/** Pipelines are listed in Jobs & Pipelines; this route
 *  forwards there (keeping ?new=1, which opens the create dialog). */
function PipelinesRedirect() {
  const router = useRouter();
  const params = useSearchParams();
  const wantsNew = params.get("new") === "1";
  useEffect(() => {
    router.replace(wantsNew ? "/jobs?new=pipeline" : "/jobs?type=pipeline");
  }, [router, wantsNew]);
  return (
    <div className="p-6">
      <Spinner />
    </div>
  );
}

export default function PipelinesPage() {
  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <PipelinesRedirect />
    </Suspense>
  );
}
