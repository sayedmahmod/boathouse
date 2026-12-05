export function tableQuery(catalog: string, schema: string, table: string, version?: string) {
  const identifier = [catalog, schema, table]
    .map((part) => "`" + part.replaceAll("`", "``") + "`")
    .join(".");
  const atVersion = version === undefined ? "" : ` VERSION AS OF ${version}`;

  return {
    catalog,
    schema,
    title: version === undefined ? `${schema}.${table}` : `${schema}.${table} (v${version})`,
    sql: `SELECT * FROM ${identifier}${atVersion} LIMIT 100`,
    tableQueryKey: JSON.stringify([catalog, schema, table, version]),
  };
}

export function tableQueryHref(catalog: string, schema: string, table: string, version?: string) {
  const params = new URLSearchParams({ catalog, schema, table });
  if (version !== undefined) params.set("version", version);
  return `/sql-editor?${params}`;
}
