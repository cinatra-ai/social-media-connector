import "server-only";

// ---------------------------------------------------------------------------
// @cinatra-ai/social-media-connector — provider-agnostic transport facade.
//
// The facade is the single chokepoint every outbound social-media post goes
// through:
//
//   caller → publishSocialMediaPostThroughSystem(post, opts)
//     → resolve provider (the named connector, else the chosen provider)
//     → delegate to provider.publish(post, opts)
//     → return receipt
//
// The routing rule: the connector the call names (`connectorId`), else the
// provider chosen for this instance (the assigned one, else the only one there
// is). No provider is used because it registered first: with several providers
// and no choice the call is refused with an error that tells the administrator
// what to do. A connector registered directly (`registerSocialMediaConnector`)
// is not a `social-post` provider of the host, so it is reached by its id only.
// ---------------------------------------------------------------------------

import type {
  SocialMediaConnector,
  SocialMediaPost,
  SocialMediaPublishReceipt,
  SocialMediaConnectorStatusResult,
} from "./contract";
import { socialMediaConnectorRegistry } from "./registry";

/**
 * Routing dependencies. The facade is provider-neutral; `register(ctx)` wires
 * them at activation via `configureSocialMediaSystem`.
 */
export interface SocialMediaSystemDeps {
  /** The provider chosen for this instance, for a call that names no
   *  connector. Throws an error that tells the administrator what to do when
   *  there is none (see `./chosen-provider`). */
  resolveChosenConnector: () => SocialMediaConnector;

  /**
   * OPTIONAL (transport-registration cutover): lazy source of connectors that self-registered behind the
   * `social-post` capability (a provider extension's serverEntry doing
   * `ctx.capabilities.registerProvider("social-post", …)`). Forwarded to the
   * registry's external resolver so BOTH read paths (get-by-id and listAll)
   * merge capability providers — neither the facade nor the host imports a
   * provider package, and a capability teardown is reflected immediately.
   */
  resolveConnectorProviders?: () => readonly SocialMediaConnector[];
}

// CROSS-COMPILATION SINGLETON: same hazard as socialMediaConnectorRegistry —
// the deps slot configured at boot (instrumentation compilation) must be visible
// to the route/RSC compilation that calls the facade. Anchor on a
// namespaced+versioned `Symbol.for(...)` key (matches email's EMAIL_SYSTEM_DEPS_KEY).
// The version moves with the shape of `SocialMediaSystemDeps`: v2 asks for the
// chosen provider, v1 asked for a connector id. Two builds of this package in
// one process then keep their own slot.
const SOCIAL_MEDIA_SYSTEM_DEPS_KEY = Symbol.for(
  "@cinatra-ai/social-media-connector:deps/v2",
);
type DepsHolder = { [k: symbol]: SocialMediaSystemDeps | null | undefined };
const _depsHolder = globalThis as unknown as DepsHolder;

export function configureSocialMediaSystem(deps: SocialMediaSystemDeps): void {
  _depsHolder[SOCIAL_MEDIA_SYSTEM_DEPS_KEY] = deps;
  // Forward the optional capability-provider resolver to the registry so both
  // read paths merge capability-registered connectors lazily (blog model).
  socialMediaConnectorRegistry.setExternalResolver(deps.resolveConnectorProviders ?? null);
}

function getDeps(): SocialMediaSystemDeps {
  const _deps = _depsHolder[SOCIAL_MEDIA_SYSTEM_DEPS_KEY] ?? null;
  if (!_deps) {
    throw new Error(
      "@cinatra-ai/social-media-connector: social-media system not configured. " +
        "Call configureSocialMediaSystem(deps) at boot (typically from " +
        "src/lib/register-social-providers.ts).",
    );
  }
  return _deps;
}

/**
 * The per-call actor/scope context the facade forwards VERBATIM to the
 * resolved provider (`provider.publish` / `provider.getStatus`).
 *
 * Fail-closed threading (cinatra-ai/cinatra#954): forwarding only `userId`
 * pinned every delegated provider lookup to personal scope — the org context
 * the caller had already resolved was dropped between the routing chain and
 * the provider call. The facade now forwards the FULL context the caller
 * genuinely resolved, and ONLY that: a key the caller did not resolve is
 * ABSENT, never defaulted or invented here. Callers resolve `userId` +
 * `orgId` today (the MCP handler resolves both from the trusted actor);
 * further scope fields (team/project) extend this shape when a caller
 * genuinely resolves them.
 *
 * NOTE: the SDK provider contract types `opts` as `{ userId?: string }`
 * today; forwarding this wider context is plain width-subtyping (extra
 * properties reach providers at runtime so an org-scope-aware provider can
 * consume them). Widening the contract type itself rides the provider-side
 * org-scope work in the SDK.
 */
export type SocialMediaProviderCallContext = {
  userId?: string;
  orgId?: string;
};

/** Build the provider call context from caller opts — resolved keys only. */
function toProviderCallContext(opts?: {
  userId?: string;
  orgId?: string;
}): SocialMediaProviderCallContext {
  const context: SocialMediaProviderCallContext = {};
  if (opts?.userId !== undefined) context.userId = opts.userId;
  if (opts?.orgId !== undefined) context.orgId = opts.orgId;
  return context;
}

function getProvider(id: string): SocialMediaConnector {
  const connector = socialMediaConnectorRegistry.get(id);
  if (!connector) {
    const known = socialMediaConnectorRegistry
      .listAll()
      .map((c) => c.definition.connectorId)
      .join(", ");
    throw new Error(
      `@cinatra-ai/social-media-connector: no social-media connector registered for id "${id}". ` +
        `Registered: [${known || "<none>"}]. ` +
        `Add a registerSocialMediaConnector(...) call in src/lib/register-social-providers.ts.`,
    );
  }
  return connector;
}

/** The connector the call names, else the one chosen for this instance. */
function resolveConnector(connectorId: string | undefined): SocialMediaConnector {
  const deps = getDeps();
  return connectorId ? getProvider(connectorId) : deps.resolveChosenConnector();
}

/**
 * Publish a post through the registered transport for the resolved connector.
 * Provider-agnostic — caller passes a generic `SocialMediaPost`; the facade
 * picks the connector by the routing rule above + delegates.
 */
export async function publishSocialMediaPostThroughSystem(
  post: SocialMediaPost,
  opts?: {
    connectorId?: string;
    userId?: string;
    orgId?: string;
  },
): Promise<SocialMediaPublishReceipt> {
  const connector = resolveConnector(opts?.connectorId);
  return connector.publish(post, toProviderCallContext(opts));
}

/**
 * Read connection status for a provider; honors the same routing rule.
 */
export async function getSocialMediaConnectorStatusThroughSystem(opts?: {
  connectorId?: string;
  userId?: string;
  orgId?: string;
}): Promise<SocialMediaConnectorStatusResult> {
  const connector = resolveConnector(opts?.connectorId);
  return connector.getStatus(toProviderCallContext(opts));
}
