// Which provider publishes when a call names no connector.
//
// The connector names no provider. It asks the host which provider this
// instance uses for the `social-post` capability
// (`ctx.capabilities.resolveChosenProvider`: the assigned provider, else the
// only one there is), takes that provider's implementation from the resolved
// provider list and checks that it has the members the facade needs. Every
// other outcome raises an error that tells the administrator what to do;
// nothing falls back to the provider that registered first. Type-only imports,
// no host import.

import type { SocialMediaConnector } from "./contract";

/** The capability the provider extensions register their implementation under. */
export const SOCIAL_POST_CAPABILITY = "social-post";

/** The slice of the host capabilities port read here (structural, so an older
 *  host's port, without the optional method, still fits). */
export type SocialMediaCapabilitiesPort = {
  resolveProviders(capability: string): { packageName: string; impl: unknown }[];
  resolveChosenProvider?(
    capability: string,
  ): { kind: "chosen"; providerId: string } | { kind: "none" } | { kind: "ambiguous" };
};

const ERROR_PREFIX = "@cinatra-ai/social-media-connector:";

export const SOCIAL_MEDIA_PROVIDER_ERRORS = {
  hostTooOld:
    `${ERROR_PREFIX} cannot tell which social-media provider is chosen: this host is too old ` +
    `(it does not offer resolveChosenProvider, SDK ABI 2.6.0). ` +
    `An administrator must update the host to a version that offers it.`,
  none:
    `${ERROR_PREFIX} no social-media provider is installed. ` +
    `An administrator must install and activate a social-media provider extension.`,
  ambiguous:
    `${ERROR_PREFIX} several social-media providers are installed and none is chosen. ` +
    `An administrator must choose one social-media provider for this instance, or remove the others.`,
  notResolved: (providerId: string) =>
    `${ERROR_PREFIX} the chosen social-media provider "${providerId}" is not among the active ` +
    `providers of the "${SOCIAL_POST_CAPABILITY}" capability. ` +
    `An administrator must activate that provider extension again, or choose another social-media provider.`,
  wrongShape: (providerId: string, missing: readonly string[]) =>
    `${ERROR_PREFIX} the chosen social-media provider "${providerId}" does not implement the ` +
    `social-media provider contract (missing: ${missing.join(", ")}). ` +
    `An administrator must update that provider extension or choose another social-media provider.`,
} as const;

/** The contract members an implementation lacks. A capability impl is `unknown`
 *  by contract, so its shape is checked before anything trusts it. */
function missingMembers(impl: unknown): string[] {
  const candidate = (typeof impl === "object" && impl !== null ? impl : {}) as {
    definition?: { connectorId?: unknown; name?: unknown };
    publish?: unknown;
    getStatus?: unknown;
  };
  const missing: string[] = [];
  if (typeof candidate.definition?.connectorId !== "string") missing.push("definition.connectorId");
  if (typeof candidate.definition?.name !== "string") missing.push("definition.name");
  if (typeof candidate.publish !== "function") missing.push("publish");
  // getStatus is REQUIRED by the contract and called unconditionally by the
  // facade's status read (getSocialMediaConnectorStatusThroughSystem).
  if (typeof candidate.getStatus !== "function") missing.push("getStatus");
  return missing;
}

export function isSocialMediaConnector(impl: unknown): impl is SocialMediaConnector {
  return missingMembers(impl).length === 0;
}

/**
 * The chosen provider's implementation. Throws the matching
 * `SOCIAL_MEDIA_PROVIDER_ERRORS` text for every case that is not "chosen,
 * present, and shaped as needed".
 */
export function resolveChosenSocialMediaConnector(
  capabilities: SocialMediaCapabilitiesPort,
): SocialMediaConnector {
  if (typeof capabilities.resolveChosenProvider !== "function") {
    throw new Error(SOCIAL_MEDIA_PROVIDER_ERRORS.hostTooOld);
  }
  const answer = capabilities.resolveChosenProvider(SOCIAL_POST_CAPABILITY);
  if (answer.kind === "none") throw new Error(SOCIAL_MEDIA_PROVIDER_ERRORS.none);
  if (answer.kind === "ambiguous") throw new Error(SOCIAL_MEDIA_PROVIDER_ERRORS.ambiguous);

  const entry = capabilities
    .resolveProviders(SOCIAL_POST_CAPABILITY)
    .find((provider) => provider.packageName === answer.providerId);
  if (!entry) throw new Error(SOCIAL_MEDIA_PROVIDER_ERRORS.notResolved(answer.providerId));
  if (!isSocialMediaConnector(entry.impl)) {
    throw new Error(
      SOCIAL_MEDIA_PROVIDER_ERRORS.wrongShape(answer.providerId, missingMembers(entry.impl)),
    );
  }
  return entry.impl;
}
