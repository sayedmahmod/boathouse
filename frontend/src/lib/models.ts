/** URL of a registered model's page. */
export function modelHref(catalog: string, schema: string, model: string): string {
  return `/models/${encodeURIComponent(catalog)}/${encodeURIComponent(schema)}/${encodeURIComponent(model)}`;
}

/** URL of one model version's page. */
export function modelVersionHref(catalog: string, schema: string, model: string, version: number | string): string {
  return `${modelHref(catalog, schema, model)}/version/${version}`;
}

/** `modelHref` for a three-part name such as `unity.ml.churn`. */
export function modelHrefFromFullName(fullName: string): string {
  const [catalog, schema, ...rest] = fullName.split(".");
  return modelHref(catalog, schema, rest.join("."));
}
