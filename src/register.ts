// The social-media-connector's `register(ctx)` server entry.
//
// Transport-registration cutover: this facade CONFIGURES ITSELF at activation — the host no longer
// imports this package to call `configureSocialMediaSystem`. The routing rule
// is: the connector the call names (`connectorId`), else the provider the host
// has chosen for the `social-post` capability (the assigned one, else the only
// one there is; `./chosen-provider`). The provider source merges the registry
// with the live `social-post` capability providers via the captured ctx (lazy
// on every read) — concrete providers register behind that capability from
// their own serverEntry.
//
// It also registers the `social_media_publish` MCP primitive through the host
// `ctx` ports: `ctx.mcp.registerTool` registers the tool, `ctx.authSession`
// resolves the trusted actor, and delivery flows through the facade.

import "server-only";
import { z } from "zod";
import type { ExtensionHostContext } from "@cinatra-ai/sdk-extensions";
import { configureSocialMediaSystem, publishSocialMediaPostThroughSystem } from "./facade";
import {
  SOCIAL_POST_CAPABILITY,
  isSocialMediaConnector,
  resolveChosenSocialMediaConnector,
} from "./chosen-provider";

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
    // Asked of the host on every call, so a changed assignment takes effect
    // without a restart.
    resolveChosenConnector: () => resolveChosenSocialMediaConnector(ctx.capabilities),
    // Lazy capability-provider source: providers that registered behind the
    // `social-post` capability surface to both registry read paths.
    resolveConnectorProviders: () =>
      ctx.capabilities
        .resolveProviders(SOCIAL_POST_CAPABILITY)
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
      "Publish a single social-media post via the social-media provider chosen for " +
      "this instance (or an explicit connectorId override). Provider-agnostic wrapper " +
      "over the social-post capability — works with any provider the operator installs.",
    inputSchema: socialMediaPublishInputSchema,
    // Written as a named property, not a spread: the host's authz inventory
    // reads a registration's object literal and refuses a spread in it.
    outward: SOCIAL_MEDIA_PUBLISH_OUTWARD.outward,
    // The five tool markings of the MCP standard. Each call writes a new post
    // to an outside network: not read-only, nothing existing is changed or
    // removed, a repeated call posts again, and the system reached is open.
    annotations: {
      title: "Publish a social media post",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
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
