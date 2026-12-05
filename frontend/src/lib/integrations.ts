export type ProviderPreset = "openrouter" | "openai" | "anthropic" | "gemini" | "groq" | "mistral" | "ollama" | "custom-openai" | "custom-anthropic" | "cli";
export type ComputeKind = "local" | "ssh" | "aws" | "azure" | "gcp";
export type ComputeTransport = "connect" | "ssh";

export interface CredentialInput {
  secret?: string;
  credential_env?: string;
  clear_credential?: boolean;
}

export interface CredentialStatus {
  has_credential: boolean;
  credential_env: string;
}

export interface ProviderInput extends CredentialInput {
  name: string;
  preset: ProviderPreset;
  base_url?: string;
  adapter?: string;
}

export interface ProviderConnection extends CredentialStatus {
  id: string;
  name: string;
  preset: ProviderPreset | "codex" | "claude";
  protocol: "openai" | "anthropic" | "cli" | "builtin";
  base_url?: string;
  adapter?: string;
}

export interface ProviderConnections {
  providers: ProviderConnection[];
  adapters: { id: string; name: string }[];
}

export interface ProviderModel {
  id: string;
  name: string;
}

export interface ExternalModelInput {
  name: string;
  provider_id: string;
  model: string;
  description: string;
}

export interface ExternalModel extends ExternalModelInput {
  id: string;
  created_at: string;
}

export interface ComputeInput extends CredentialInput {
  name: string;
  kind: ComputeKind;
  transport: ComputeTransport;
  endpoint?: string;
  ssh_target?: string;
  ssh_port?: number;
  remote_port?: number;
}

export interface ComputeTarget extends CredentialStatus, Omit<ComputeInput, keyof CredentialInput> {
  id: string;
}

export interface ComputeTargets {
  targets: ComputeTarget[];
  default_id: string;
}

export interface ComputeProbe {
  reachable: boolean;
  version?: string;
  error?: string;
  catalogs?: string[];
}

export interface CatalogConnection extends CredentialStatus {
  source: "environment" | "settings";
  url: string;
  spark_url: string;
}

export const COMPUTE_KINDS: Record<ComputeKind, string> = {
  local: "Local",
  ssh: "SSH",
  aws: "AWS",
  azure: "Azure",
  gcp: "Google Cloud",
};

export const PROVIDER_PRESETS: Record<ProviderPreset, { label: string; url?: string }> = {
  openrouter: { label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  openai: { label: "OpenAI API", url: "https://api.openai.com/v1" },
  anthropic: { label: "Anthropic API", url: "https://api.anthropic.com/v1" },
  gemini: { label: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  groq: { label: "Groq", url: "https://api.groq.com/openai/v1" },
  mistral: { label: "Mistral", url: "https://api.mistral.ai/openai/v1" },
  ollama: { label: "Ollama", url: "http://127.0.0.1:11434/v1" },
  "custom-openai": { label: "OpenAI compatible" },
  "custom-anthropic": { label: "Anthropic compatible" },
  cli: { label: "Local CLI adapter" },
};
