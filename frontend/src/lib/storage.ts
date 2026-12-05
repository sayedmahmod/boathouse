/** Where the workspace puts the Delta files of tables it creates.
 *
 * Unity Catalog OSS rejects managed tables, so every table is EXTERNAL under
 * the warehouse directory that is mounted into the Spark containers. Tables in
 * the default `unity` catalog keep the historical schema/table layout; other
 * catalogs get their own prefix so equal schema and table names never share a
 * directory. backend/app/spark.py:table_location uses the same rule. */
export const WAREHOUSE_ROOT = "file:///data/warehouse";

export function tableLocation(catalog: string, schema: string, table: string): string {
  const prefix = catalog === "unity" ? "" : `${catalog}/`;
  return `${WAREHOUSE_ROOT}/${prefix}${schema}/${table}`;
}
