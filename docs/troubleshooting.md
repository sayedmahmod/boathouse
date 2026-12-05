# Troubleshooting

## A service on the home page is not healthy

The home page checks Spark Connect, the Spark master, Unity Catalog and object storage. Check the endpoint of the failing service:

```bash
curl -s http://localhost:8081/api/2.1/unity-catalog/catalogs   # Unity Catalog
curl -s http://localhost:8082                                    # Spark master UI
docker ps --format '{{.Names}} {{.Status}}'
```

If you use other ports or hosts, set the variables in [configuration](configuration.md).

## Stack fixes for the local open-lakehouse stack

On Docker Desktop for macOS, the local open-lakehouse stack can need these changes. Make them in your copy of the open-lakehouse repository, not in Boathouse.

| Symptom | Cause | Fix |
| --- | --- | --- |
| Spark cannot reach object storage | The Spark containers use `network_mode: host`, which on Docker Desktop is the Linux VM, not the Mac. | In `config/spark/spark-defaults.conf` and `config/unity-catalog/server.properties`, change the S3 endpoint from `localhost:8333` to `host.docker.internal:8333`. |
| SeaweedFS rejects Spark requests | Spark signs its requests, and SeaweedFS rejects signed requests without configured credentials. | Run SeaweedFS with an S3 identity file, for example `~/seaweedfs-data/s3.json`. |
| `Failed to find data source: kafka` | The Kafka connector jars are not on the Spark classpath. | Add `spark-sql-kafka-0-10`, `spark-token-provider-kafka-0-10`, `kafka-clients` and `commons-pool2` to `spark.jars`, then restart the Spark containers. |
| The Unity Catalog container is always `unhealthy` | The health check calls `curl`, which the image does not contain. | Use `wget` in the health check of `docker-compose-unity-catalog.yml`. |
| Catalogs disappear after a container recreate | The Unity Catalog database is not on a volume. | Mount a volume at `/home/unitycatalog/etc/db`. |

## Tables exist on disk but not in the catalog

This happens after the Unity Catalog database was lost. Open **Catalog**: the explorer lists Delta tables in `LAKEHOUSE_WAREHOUSE_DIR` that Unity Catalog does not know. Select them to register them again as external tables.

## Spark Connect restarted

Boathouse detects the lost session, creates a new one and retries the statement once. Notebook variables survive. Create DataFrames from before the restart again.

## A notebook cell does not stop

**Interrupt** cancels the Spark jobs of the cell and raises an exception in its thread. A cell that waits in native code stops only when that call returns. Restart the kernel from the compute menu of the notebook if needed.

## A served model shows "Not ready (Update failed)"

The model needs a Python package that is not installed in `backend/.venv`. Open **Events** on the endpoint to see the error, install the package, and update the endpoint.

## Development server errors on exFAT drives

The Turbopack cache database can break on exFAT volumes. `npm run dev` therefore uses webpack, and production builds turn off the Turbopack file system cache (`turbopackFileSystemCacheForBuild: false`). Keep these settings if the repository lives on an exFAT drive.

## Build next to a running instance

Set a separate output directory for both commands:

```bash
LAKEHOUSE_NEXT_DIST_DIR=.next/release npm run build
LAKEHOUSE_NEXT_DIST_DIR=.next/release npm run start -- --hostname 127.0.0.1
```

## Still stuck?

Open an issue with the bug report template. Include the versions, the steps and the API log. Remove secrets, tokens and private data from logs first.
