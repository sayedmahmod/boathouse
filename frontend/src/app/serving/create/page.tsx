"use client";

import { useSearchParams } from "next/navigation";
import React, { Suspense } from "react";

import { PageHeader } from "@/components/shell/PageHeader";
import { EndpointForm, SERVING_HREF } from "@/components/serving/serving";

function CreateEndpoint() {
  const params = useSearchParams();
  return (
    <div className="pb-10">
      <PageHeader title="Create serving endpoint" breadcrumbs={[{ label: "Serving endpoints", href: SERVING_HREF }]} />
      <div className="px-6">
        <EndpointForm initialEntity={params.get("entity") ?? undefined} initialVersion={params.get("version") ?? undefined} />
      </div>
    </div>
  );
}

export default function CreateEndpointPage() {
  return (
    <Suspense>
      <CreateEndpoint />
    </Suspense>
  );
}
