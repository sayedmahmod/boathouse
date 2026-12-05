# Boathouse Compute Kit

The kit starts Spark Connect 4.1 with Delta and Unity Catalog connectors.
The default connector profile supports the workspace’s Unity Catalog OSS 0.4.x
stack. Set `LAKEHOUSE_UC_CONNECTOR=current` for Unity Catalog 0.7 deployments
using the Delta REST API. The Compose service listens on the host’s loopback interface.
Choose a larger VM for more cores and memory, or point the driver at your
own compatible Spark Standalone cluster with `LAKEHOUSE_SPARK_MASTER`.
In standalone mode the driver, workers and shared storage must be routable
through your private network. Keep their RPC and UI ports private.

## Deploy and connect

1. Install Docker Engine and the Docker Compose plugin on your Linux host.
   Set up the host account to run Docker and verify its SSH host key from
   the machine running the Lakehouse API.
2. Run `bash deploy.sh --local` on the API host or
   `bash deploy.sh HOST_ALIAS` for another host. The remote install lives in
   `~/.local/share/boathouse-compute`. Edit the optional `.env` next to
   the remote `compose.yaml` and deploy again to change resources or storage.
   The deploy script preserves the remote `.env` and data directory.
3. In **Settings → Compute targets**, select the host type. For local compute,
   use `sc://127.0.0.1:15002`. For remote compute choose **SSH tunnel** and enter
   the same SSH alias from the API host’s OpenSSH configuration. Use the SSH
   agent or an `IdentityFile` on that host. For an alternate OpenSSH config,
   set `LAKEHOUSE_SSH_CONFIG` on the API host. For a private, authenticated gRPC
   gateway, use its `sc://HOST:443/;use_ssl=true` endpoint and the gateway’s
   bearer credential. A separately managed tunnel can also terminate on
   API-host loopback. Managed Spark services need to expose compatible
   Spark Connect gRPC; a batch job API alone is a different interface.
4. Save, run **Test** and select the target in the SQL editor. To direct
   the workspace’s shared Spark gateway there, choose **Make default**.
   The Compute page’s existing driver, master, worker and log panels describe
   the infrastructure configured for those monitors. A Spark Connect connection
   alone does not grant access to those management APIs or provision machines.

## Cloud hosts

Use a private VM and a provider identity on the API host or your operator
machine. The Workspace stores the Spark endpoint or the SSH alias and
optionally the TLS gateway’s token. Cloud credentials and SSH private keys
belong to the provider CLI, SSH agent or host identity.

| Cloud | Host | Connect from the API host |
| --- | --- | --- |
| AWS | EC2 with SSM Agent and an instance profile | Use [Session Manager port forwarding](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html) to the host’s loopback 15002, or use SSH over SSM as the alias’s ProxyCommand and select SSH tunnel. |
| Azure | Azure VM in a VNet | Use [Azure Bastion native client](https://learn.microsoft.com/azure/bastion/connect-native-client-windows) to reach SSH on port 22, then forward the kit’s loopback port through SSH. A private VM reachable through VPN can use the normal SSH alias. |
| Google Cloud | Compute Engine VM with OS Login or an authorized SSH key | Use [IAP for SSH](https://docs.cloud.google.com/compute/docs/connect/ssh-using-iap) with an SSH alias, then select SSH tunnel. Forward SSH (port 22) through IAP. The Spark service stays on loopback. |

These steps attach a VM you operate. Provisioning, VM sizing, billing, quotas,
instance identities and network policy remain with your cloud account.

For an EC2 instance managed by Systems Manager, the API host can run the
forwarder directly using its AWS profile and the Session Manager plugin.
Select **AWS → Spark Connect endpoint** and enter `sc://127.0.0.1:15020`.

```bash
aws sso login --profile lakehouse
aws ssm start-session --profile lakehouse --target INSTANCE_ID \
  --document-name AWS-StartPortForwardingSession \
  --parameters 'portNumber=["15002"],localPortNumber=["15020"]'
```

For Azure Bastion, sign in with `az login` and forward SSH to a local port.
Use the corresponding SSH host alias in Lakehouse. In the alias set
`HostName 127.0.0.1`, `Port 12022`, the VM user and a pinned host key
with `HostKeyAlias`. Keep the Bastion tunnel running on the API host.

```bash
az network bastion tunnel --name BASTION --resource-group GROUP \
  --target-resource-id VM_RESOURCE_ID --resource-port 22 --port 12022
```

For Google Cloud, sign in with `gcloud auth login`. Use the IAP SSH command
to verify access. The `--dry-run` form prints the SSH arguments and IAP
`ProxyCommand` you can use in an OpenSSH alias for the kit and workspace.

```bash
gcloud compute ssh INSTANCE --project PROJECT --zone ZONE --tunnel-through-iap
gcloud compute ssh INSTANCE --project PROJECT --zone ZONE --tunnel-through-iap --dry-run
```

## Connect Unity Catalog and storage

In **Settings → Unity Catalog**, enter the Unity Catalog REST origin as seen
by the workspace API and the origin as seen by the Spark driver. They can
differ, for example `http://localhost:8081` from the API host and
`http://host.docker.internal:8081` from Docker on that host. Use HTTPS
for network endpoints carrying a bearer token. The Spark driver and executors
must also reach the table’s storage URI, and the workspace API must reach the
Unity Catalog REST API independently of the Spark tunnel.

The kit uses `LAKEHOUSE_UC_SPARK_URL` as its driver-side default. Override it
in workspace settings or in the kit’s `.env` when the catalog is on another host.

Select `s3`, `azure`, `gcs` or `file` via `LAKEHOUSE_STORAGE`. Configure
the backing storage in Unity Catalog and use credential vending or the cloud’s
supported workload identity for your connector and container network. For
custom Hadoop filesystem settings, supply them using your Spark deployment’s
configuration at `conf/spark-defaults.conf`. Avoid placing cloud
secrets in Compose files. A table registered with a `file:///data/...` URI
requires the same files at that path on the compute host. Files on a developer
machine do not become available to a cloud VM by changing the Connect endpoint.

Use a limited Spark and catalog identity. Spark Connect is a gRPC execution
interface with no built-in authentication. Keep the port local to an
authenticated tunnel or protect it with a TLS-authenticating gRPC proxy.
The workspace credential store accepts static bearer tokens. Rotation or
short-lived provider sessions must be handled by the operator.

[Apache Spark Connect](https://spark.apache.org/docs/latest/spark-connect-overview.html)
· [Unity Catalog Spark configuration](https://unitycatalog.io/docs/how-to/configure-spark/)
· [Unity Catalog table storage](https://github.com/unitycatalog/unitycatalog/blob/main/docs/integrations/unity-catalog-spark.md)
