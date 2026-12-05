import { Cable, Cloud, Cpu, Layers2, Monitor, Network, Server, Sparkles, Terminal } from "lucide-react";
import type { ComputeKind, ProviderConnection } from "@/lib/integrations";

const COMPUTE_ICONS = {
  local: Monitor,
  ssh: Terminal,
  aws: Server,
  azure: Layers2,
  gcp: Cloud,
};

export function ComputeIcon({ kind }: { kind: ComputeKind }) {
  const Icon = COMPUTE_ICONS[kind];
  return <Icon size={17} aria-hidden="true" />;
}

export function ProviderIcon({ preset }: { preset: ProviderConnection["preset"] }) {
  switch (preset) {
    case "openrouter": return <Network size={17} aria-hidden="true" />;
    case "codex": case "claude": case "cli": return <Terminal size={17} aria-hidden="true" />;
    case "ollama": return <Cpu size={17} aria-hidden="true" />;
    case "custom-openai": case "custom-anthropic": return <Cable size={17} aria-hidden="true" />;
    case "anthropic": return <Sparkles size={17} aria-hidden="true" />;
    default: return <Cloud size={17} aria-hidden="true" />;
  }
}
