import { request, requestUpload } from "../request";

export interface PluginConfigField {
  name: string;
  label?: string;
  type?: string;
  required?: boolean;
  placeholder?: string;
  help?: string;
}

export interface SocialTriggerPolicy {
  blockedTerms?: string[];
  mode: "disabled" | "mention_only" | "smart" | "probability" | "always";
  replyProbability: number;
  smartScoreThreshold: number;
  decisionModelEnabled?: boolean;
  decisionModelTimeoutMs?: number;
  decisionModelMaxCallsPerDay?: number;
  cooldownSeconds: number;
  maxPassiveRepliesPerHour: number;
  maxPassiveRepliesPerDay: number;
  maxConsecutiveReplies: number;
  maxBotReplyRatio: number;
  randomDelayMinMs: number;
  randomDelayMaxMs: number;
  debounceMs: number;
  contextMessages: number;
  contextTtlSeconds: number;
  mentionBypassCooldown: boolean;
  quietHours: { enabled: boolean; start: string; end: string };
}

export type SocialTriggerScope =
  | "defaults"
  | "channelTypes"
  | "channelInstances"
  | "groups"
  | "groupAgents";

export interface SocialTriggerPolicySettings {
  policy: SocialTriggerPolicy;
  inheritedPolicy: SocialTriggerPolicy;
  overrides: Partial<SocialTriggerPolicy>;
  allowed: boolean;
  policySource: Record<string, string>;
}

export interface SocialTriggerChannel {
  channelKind: string;
  channelId: string;
  channelName: string;
  agentId: string;
  settings: SocialTriggerPolicySettings;
}

export interface SocialTriggerGroup extends SocialTriggerChannel {
  groupId: string;
  groupName?: string | null;
  updatedAt: number;
  ready: boolean;
  channelEnabled: boolean;
  policyKnown?: boolean;
  groupPolicyEnabled: boolean;
  groupVisibility: string;
  channelParticipationEnabled: boolean;
  hostActivation: string;
  agentSettings: SocialTriggerPolicySettings;
}

export interface SocialTriggerSettings {
  enabled: boolean;
  dryRun: boolean;
  timezone: string;
  decisionModelSupported?: boolean;
  decisionModelConfigured?: boolean | null;
  recent: {
    reasonCode: string;
    event: string;
    decisionSource?: "model" | "rules" | "policy";
  } | null;
  defaults: SocialTriggerPolicySettings;
  channels: SocialTriggerChannel[];
  channelTypes: {
    channelKind: string;
    settings: SocialTriggerPolicySettings;
  }[];
  groups: SocialTriggerGroup[];
}

export interface PluginAppItem {
  key: string;
  permission: string;
  plugin_id: string;
  app_id: string;
  name: string;
  labels?: Record<string, string>;
  description?: string;
  icon?: string;
  mode: "iframe" | "esm";
  entry: string;
  entry_url: string;
  asset_base_url: string;
  order?: number;
}

export interface PluginAppSessionResponse {
  entry_url: string;
  expires_in: number;
}

export interface InstalledPlugin {
  settings_ui?: { entry: string; manifest?: string } | null;
  id: string;
  version?: string;
  name?: string;
  kind?: string;
  description?: string;
  /** Provider / author name from plugin.yaml (empty means Octop official). */
  author?: string | null;
  /** Emoji, absolute image URL, or plugin-relative path resolved to ``/api/plugins/.../ui/...``. */
  icon?: string | null;
  /** Catalog group slug from plugin.yaml (e.g. lifestyle, games). */
  group?: string | null;
  requires?: string[];
  path?: string;
  loaded?: boolean;
  /** Global enable switch from config.json (default true). */
  enabled?: boolean;
  visibility?: "all" | "groups";
  group_ids?: string[];
  error?: string;
  ui?: { entry: string; manifest: string } | null;
  apps?: PluginAppItem[];
  tools?: {
    name: string;
    description?: string;
    config_fields?: PluginConfigField[];
  }[];
  /** Skill directory names copied into an expert workspace. */
  skills?: string[];
  /** Middleware hooks registered in ``setup``. */
  hooks?: number;
  /** Chat UI surfaces (manifest renderers, or one when ``ui`` exists). */
  ui_windows?: number;
}

export interface AgentPluginTool {
  plugin_id: string;
  name: string;
  description?: string;
  config_fields: PluginConfigField[];
  enabled: boolean;
  config: Record<string, unknown>;
}

export type AgentPluginsConfig = Record<
  string,
  {
    enabled?: boolean;
    tools?: Record<
      string,
      {
        enabled?: boolean;
        config?: Record<string, unknown>;
      }
    >;
  }
>;

export interface AgentPlugin {
  id: string;
  version?: string | null;
  name?: string | null;
  kind?: string | null;
  description?: string | null;
  author?: string | null;
  icon?: string | null;
  group?: string | null;
  loaded: boolean;
  global_enabled: boolean;
  agent_enabled: boolean;
  /** Effective state: global and Agent switches must both be enabled. */
  enabled: boolean;
  tools: InstalledPlugin["tools"];
}

export interface MarketPlugin {
  id: string;
  version?: string;
  name?: string;
  kind?: string;
  description?: string;
  author?: string | null;
  icon?: string | null;
  group?: string | null;
  requires?: string[];
  installed?: boolean;
  installed_version?: string | null;
  update_available?: boolean;
  error?: string;
}

export const pluginsApi = {
  getSocialTriggerSettings(): Promise<SocialTriggerSettings> {
    return request("/plugins/social-trigger/settings");
  },

  saveSocialTriggerSettings(
    settings: Partial<SocialTriggerPolicy> & {
      enabled?: boolean;
      dryRun?: boolean;
      channelKind?: string;
      channelId?: string;
      groupId?: string;
      agentId?: string;
      scope?: SocialTriggerScope;
      reset?: boolean;
    },
  ): Promise<{ status: string }> {
    return request("/plugins/social-trigger/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    });
  },

  list(): Promise<InstalledPlugin[]> {
    return request<InstalledPlugin[]>("/plugins");
  },

  listApps(): Promise<PluginAppItem[]> {
    return request<{ apps: PluginAppItem[] }>("/plugins/apps").then(
      (res) => res.apps ?? [],
    );
  },

  createAppSession(
    pluginId: string,
    appId: string,
  ): Promise<PluginAppSessionResponse> {
    return request<PluginAppSessionResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/apps/${encodeURIComponent(
        appId,
      )}/session`,
      { method: "POST" },
    );
  },

  listMarket(): Promise<MarketPlugin[]> {
    return request<MarketPlugin[]>("/plugins/market");
  },

  installFromMarket(
    pluginId: string,
    version?: string,
  ): Promise<{ id: string; version: string; name: string; kind: string }> {
    const params = new URLSearchParams();
    if (version) params.set("version", version);
    const qs = params.toString();
    return request(
      `/plugins/market/${encodeURIComponent(pluginId)}/install${
        qs ? `?${qs}` : ""
      }`,
      {
        method: "POST",
      },
    );
  },

  install(
    url: string,
    force = false,
  ): Promise<{ id: string; version: string; name: string; kind: string }> {
    return request("/plugins/install", {
      method: "POST",
      body: JSON.stringify({ url, force }),
    });
  },

  upload(
    file: File,
    force: boolean,
  ): Promise<{ id: string; version: string; name: string; kind: string }> {
    const formData = new FormData();
    formData.append("file", file);
    if (force) formData.append("force", "true");
    return requestUpload("/plugins/upload", formData);
  },

  uninstall(pluginId: string): Promise<{ status: string; id: string }> {
    return request(`/plugins/${encodeURIComponent(pluginId)}`, {
      method: "DELETE",
    });
  },

  setEnabled(pluginId: string, enabled: boolean): Promise<InstalledPlugin> {
    return request(`/plugins/${encodeURIComponent(pluginId)}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    });
  },

  setVisibility(
    pluginId: string,
    body: { visibility: "all" | "groups"; group_ids?: string[] },
  ): Promise<InstalledPlugin> {
    return request(`/plugins/${encodeURIComponent(pluginId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },

  reload(): Promise<{
    status: string;
    loaded: { id: string; version: string; kind: string }[];
  }> {
    return request("/plugins/reload", { method: "POST" });
  },

  listAgentTools(agentId: string): Promise<{ tools: AgentPluginTool[] }> {
    return request(`/plugins/agents/${encodeURIComponent(agentId)}/tools`);
  },

  patchAgentTools(
    agentId: string,
    plugins: AgentPluginsConfig,
  ): Promise<{ status: string }> {
    return request(`/plugins/agents/${encodeURIComponent(agentId)}/tools`, {
      method: "PATCH",
      body: JSON.stringify({ plugins }),
    });
  },

  listAgentPlugins(agentId: string): Promise<{ plugins: AgentPlugin[] }> {
    return request(`/plugins/agents/${encodeURIComponent(agentId)}`);
  },

  patchAgentPlugins(
    agentId: string,
    plugins: Record<string, { enabled: boolean }>,
  ): Promise<{ plugins: AgentPlugin[] }> {
    return request(`/plugins/agents/${encodeURIComponent(agentId)}`, {
      method: "PATCH",
      body: JSON.stringify({ plugins }),
    });
  },
};
