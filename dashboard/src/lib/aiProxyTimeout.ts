/**
 * How long the dashboard waits for the bridge on an AI recipe request
 * (generate, repair).
 *
 * `bridgeFetch` defaults to 8 s, which suits ordinary bridge calls. The
 * bridge gives the model up to 60 s for these tasks (`timeoutMs: 60_000` in
 * `src/recipeOrchestration.ts`), then lints the result, so the proxy waits
 * longer than that. With the default, any generation slower than 8 s was cut
 * off here and reported as "Bridge unreachable" while the bridge was still
 * working.
 */
export const AI_RECIPE_PROXY_TIMEOUT_MS = 75_000;
