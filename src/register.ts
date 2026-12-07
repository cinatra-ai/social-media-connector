// The social-media-connector's `register(ctx)` server entry.
//
// Transport-registration cutover: this facade CONFIGURES ITSELF at activation — the host no longer
// imports this package to call `configureSocialMediaSystem`. The routing chain
// (explicit `connectorId` → first registered) lives entirely in-package, and
// the provider source merges the registry with the live `social-post`
// capability providers via the captured ctx (lazy on every read) — concrete
// providers (linkedin today) register behind that capability from their own
// serverEntry.
//
// It also registers the `social_media_publish` MCP primitive through the host
// `ctx` ports: `ctx.mcp.registerTool` registers the tool, `ctx.authSession`
// resolves the trusted actor, and delivery flows through the facade.

import "server-only";
import { z } from "zod";
import type { ExtensionHostContext } from "@cinatra-ai/sdk-extensions";
import { configureSocialMediaSystem, publishSocialMediaPostThroughSystem } from "./facade";
import type { SocialMediaConnector } from "./contract";
import { socialMediaConnectorRegistry } from "./registry";

// Structural guard: a capability impl is `unknown` by contract — validate the
// SocialMediaConnector shape before the registry trusts it.
function isSocialMediaConnector(impl: unknown): impl is SocialMediaConnector {
  if (typeof impl !== "object" || impl === null) return false;
  const candidate = impl as {
    definition?: { connectorId?: unknown; name?: unknown };
    publish?: unknown;
    getStatus?: unknown;
  };
  return (
    typeof candidate.definition?.connectorId === "string" &&
    typeof candidate.definition?.name === "string" &&
    typeof candidate.publish === "function" &&
    // getStatus is REQUIRED by the contract and called unconditionally by the
    // facade's status read (getSocialMediaConnectorStatusThroughSystem) — a
    // provider without it must never pass the guard.
    typeof candidate.getStatus === "function"
  );
}

/**
 * Routing chain — explicit `connectorId` → first registered. Intentionally
 * simple; richer routing (per-org default, per-user override) can be added via
 * the same `SocialMediaSystemDeps` injection point.
 */
async function resolveConnectorId(opts: {
  explicitConnectorId?: string;
  userId?: string;
  orgId?: string;
}): Promise<string> {
  if (opts.explicitConnectorId) {
    return opts.explicitConnectorId;
  }
  const first = socialMediaConnectorRegistry.listAll()[0];
  if (!first) {
    throw new Error(
      "No social-media connector is registered. A provider extension registers one " +
        "behind the `social-post` capability from its serverEntry.",
    );
  }
  return first.definition.connectorId;
}

const socialMediaPublishInputSchema = z.object({
  accountId: z.string().min(1),
  destinationType: z.enum(["member", "organization"]),
  destinationId: z.string().min(1),
  content: z.string().min(1),
  connectorId: z.string().optional(),
});

const nonEmpty = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v : undefined;

// cinatra#3745: `social_media_publish` publishes on a person's behalf, so its
// registration declares `outward`: the host holds each call of it during an
// agent run for the person's recorded decision. It takes free text and no
// stored item, so it names no subject. A declaration only adds a hold; it never
// authorizes a call. A host that does not read the field ignores it. Kept in
// one constant so an SDK config type without the field still accepts it. The
// registration below names `outward: SOCIAL_MEDIA_PUBLISH_OUTWARD.outward`,
// because the host's authz inventory refuses a spread in that registration.
const SOCIAL_MEDIA_PUBLISH_OUTWARD = { outward: {} };

export function register(ctx: ExtensionHostContext): void {
  configureSocialMediaSystem({
    resolveConnectorId,
    // Lazy capability-provider source: providers that registered behind the
    // `social-post` capability surface to both registry read paths.
    resolveConnectorProviders: () =>
      ctx.capabilities
        .resolveProviders("social-post")
        .map((p) => p.impl)
        .filter(isSocialMediaConnector),
  });

  // Lazy/guarded host-access cutover: the host's blog/LinkedIn publish path
  // (src/lib/blog/generation.ts) resolves the publish facade through the
  // capability registry instead of value-importing this package. Provider
  // absence degrades that pipeline step with a descriptive error.
  ctx.capabilities.registerProvider("social-media-system", {
    packageName: "@cinatra-ai/social-media-connector",
    impl: {
      publishPost: (
        post: Parameters<typeof publishSocialMediaPostThroughSystem>[0],
        opts: Parameters<typeof publishSocialMediaPostThroughSystem>[1],
      ) => publishSocialMediaPostThroughSystem(post, opts),
    },
  });

  ctx.mcp.registerTool({
    name: "social_media_publish",
    description:
      "Publish a single social-media post via the user's primary social-media " +
      "connector (or an explicit connectorId override). Provider-agnostic wrapper " +
      "over the social-post capability — works with LinkedIn today and any future " +
      "provider (Twitter/X, Threads, etc.) the operator registers.",
    inputSchema: socialMediaPublishInputSchema,
    // Written as a named property, not a spread: the host's authz inventory
    // reads a registration's object literal and refuses a spread in it.
    outward: SOCIAL_MEDIA_PUBLISH_OUTWARD.outward,
    handler: async (rawInput) => {
      const input = socialMediaPublishInputSchema.parse(rawInput);
      const actor = await ctx.authSession.getActor();
      const userId = nonEmpty(actor?.userId);
      const orgId = nonEmpty(actor?.organizationId);
      return publishSocialMediaPostThroughSystem(
        {
          accountId: input.accountId,
          destinationType: input.destinationType,
          destinationId: input.destinationId,
          content: input.content,
        },
        { connectorId: input.connectorId, userId, orgId },
      );
    },
  });
}
