"use client";

import { useParams } from "next/navigation";
import React from "react";

import { PageHeader } from "@/components/shell/PageHeader";
import { EndpointForm, SERVING_HREF, endpointHref } from "@/components/serving/serving";
import { ErrorBanner, Skeleton } from "@/components/ui";
import { api } from "@/lib/api";
import { useAsync } from "@/lib/useAsync";

export default function EditEndpointPage() {
  const name = decodeURIComponent(useParams<{ name: string }>().name);
  const endpoint = useAsync(() => api.serving.get(name), [name]);
  return (
    <div className="pb-10">
      <PageHeader
        title="Edit serving endpoint"
        breadcrumbs={[
          { label: "Serving endpoints", href: SERVING_HREF },
          { label: name, href: endpointHref(name) },
        ]}
      />
      <div className="px-6">
        {endpoint.loading && !endpoint.data && <Skeleton style={{ height: 240 }} />}
        {endpoint.error && <ErrorBanner message={endpoint.error} onRetry={endpoint.reload} />}
        {endpoint.data && <EndpointForm key={endpoint.data.updated_at} existing={endpoint.data} />}
      </div>
    </div>
  );
}
