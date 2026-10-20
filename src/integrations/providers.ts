export interface ProviderSnapshot {
  provider: "search_console" | "analytics";
  mode: "fixture" | "live";
  label: string;
  disclaimer: string;
  configured: boolean;
  data: { properties: [] } | null;
  error: string | null;
}

const FIXTURE_DISCLAIMER =
  "Fixture adapter. No account is authorized. This response contains no traffic, rankings, queries, backlinks, or search volume. Those figures are not estimated here.";

export function searchConsoleSnapshot(env: NodeJS.ProcessEnv = process.env): ProviderSnapshot {
  if (!env.SEARCH_CONSOLE_CREDENTIALS) {
    return {
      provider: "search_console",
      mode: "fixture",
      label: "Fixture adapter",
      disclaimer: FIXTURE_DISCLAIMER,
      configured: false,
      data: { properties: [] },
      error: null,
    };
  }
  return {
    provider: "search_console",
    mode: "live",
    label: "Live adapter not enabled",
    disclaimer:
      "Search Console credentials are present in the environment. This build does not call the Search Console API, so it returns no properties and no metrics.",
    configured: true,
    data: null,
    error: "live_provider_call_not_enabled",
  };
}

export function analyticsSnapshot(env: NodeJS.ProcessEnv = process.env): ProviderSnapshot {
  if (!env.ANALYTICS_CREDENTIALS) {
    return {
      provider: "analytics",
      mode: "fixture",
      label: "Fixture adapter",
      disclaimer: FIXTURE_DISCLAIMER,
      configured: false,
      data: { properties: [] },
      error: null,
    };
  }
  return {
    provider: "analytics",
    mode: "live",
    label: "Live adapter not enabled",
    disclaimer:
      "Analytics credentials are present in the environment. This build does not call an analytics API, so it returns no sessions, users, or conversions.",
    configured: true,
    data: null,
    error: "live_provider_call_not_enabled",
  };
}
