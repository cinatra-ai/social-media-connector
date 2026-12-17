// The facade publishes through the provider the host has chosen for the
// `social-post` capability: the assigned one, else the only one there is, and
// never the one that registered first (cinatra#5121). Every other case raises
// an error that tells the administrator what to do, and nothing is published.
// Provider names below are made up. Each test goes through `register(ctx)`.

import { describe, it, expect, vi, beforeEach } from "vitest";

// `register.ts` and the facade import `server-only`, which throws outside a
// Next bundle.
vi.mock("server-only", () => ({}));

import {
  publishSocialMediaPostThroughSystem,
  getSocialMediaConnectorStatusThroughSystem,
} from "../facade";
import { socialMediaConnectorRegistry } from "../registry";
import { register } from "../register";

const ONE = "@example/social-provider-one";
const TWO = "@example/social-provider-two";
const GONE = "@example/social-provider-gone";

const PREFIX = "@cinatra-ai/social-media-connector:";
const AMBIGUOUS =
  `${PREFIX} several social-media providers are installed and none is chosen. ` +
  "An administrator must choose one social-media provider for this instance, or remove the others.";

const post = {
  accountId: "acct-1",
  destinationType: "member" as const,
  destinationId: "member-1",
  content: "hello",
};

/** Records which provider published or answered the status read. */
let used: string[];

function provider(packageName: string, connectorId = packageName) {
  return {
    packageName,
    impl: {
      definition: {
        connectorId,
        name: connectorId,
        slug: "s",
        description: "",
        settingsHref: "/settings",
      },
      publish: vi.fn(async () => {
        used.push(`publish:${packageName}`);
        return { providerId: connectorId, providerPostId: "p-1", publishedAt: "2026-01-01T00:00:00.000Z" };
      }),
      getStatus: vi.fn(async () => {
        used.push(`status:${packageName}`);
        return { status: "connected" as const };
      }),
    },
  };
}

type ProviderRecord = { packageName: string; impl: unknown };

/** A host that answers by its own rule: a valid assignment, else the only
 *  provider, else "ambiguous" or "none". The state is read on every call. */
function activate(state: {
  providers: ProviderRecord[];
  assigned?: string;
  /** An older host: its capabilities port has no `resolveChosenProvider`. */
  older?: boolean;
  /** An answer that does not fit the provider list. */
  answer?: unknown;
}) {
  const tools: { name: string; handler: (input: unknown) => Promise<unknown> }[] = [];
  const registered = new Map<string, { publishPost: (post: unknown, opts: unknown) => Promise<unknown> }>();
  const resolveChosenProvider = vi.fn((_capability: string) => {
    if (state.answer) return state.answer;
    if (state.providers.length === 0) return { kind: "none" };
    if (state.providers.length === 1) {
      return { kind: "chosen", providerId: state.providers[0].packageName };
    }
    return state.providers.some((p) => p.packageName === state.assigned)
      ? { kind: "chosen", providerId: state.assigned }
      : { kind: "ambiguous" };
  });
  register({
    capabilities: {
      resolveProviders: (capability: string) => (capability === "social-post" ? state.providers : []),
      registerProvider: (capability: string, entry: { impl: never }) => {
        registered.set(capability, entry.impl);
      },
      ...(state.older ? {} : { resolveChosenProvider }),
    },
    mcp: { registerTool: (tool: (typeof tools)[number]) => tools.push(tool) },
    authSession: { getActor: async () => ({ userId: "u-1", organizationId: "o-1" }) },
  } as never);
  return { tool: tools[0], system: registered.get("social-media-system")!, resolveChosenProvider };
}

beforeEach(() => {
  used = [];
  socialMediaConnectorRegistry._clearForTests();
});

describe("a call that names no connector uses the provider the host has chosen", () => {
  it("one provider: it publishes, and the host was asked for the social-post capability", async () => {
    const { resolveChosenProvider } = activate({ providers: [provider(ONE)] });
    await publishSocialMediaPostThroughSystem(post);
    expect(used).toEqual([`publish:${ONE}`]);
    expect(resolveChosenProvider).toHaveBeenCalledWith("social-post");
  });

  it("several with an assignment: the assigned one is used on every road, not the first registered", async () => {
    const { tool, system } = activate({ providers: [provider(ONE), provider(TWO)], assigned: TWO });
    await publishSocialMediaPostThroughSystem(post);
    await getSocialMediaConnectorStatusThroughSystem();
    await tool.handler(post);
    await system.publishPost(post, { userId: "u-1" });
    expect(used).toEqual([`publish:${TWO}`, `status:${TWO}`, `publish:${TWO}`, `publish:${TWO}`]);
  });

  it("two packages that share a connector id: the assigned package is used", async () => {
    activate({ providers: [provider(ONE, "same"), provider(TWO, "same")], assigned: TWO });
    await publishSocialMediaPostThroughSystem(post);
    expect(used).toEqual([`publish:${TWO}`]);
  });

  it("a changed assignment takes effect on the next call", async () => {
    const state = { providers: [provider(ONE), provider(TWO)], assigned: TWO };
    activate(state);
    await publishSocialMediaPostThroughSystem(post);
    state.assigned = ONE;
    await publishSocialMediaPostThroughSystem(post);
    expect(used).toEqual([`publish:${TWO}`, `publish:${ONE}`]);
  });

  it("several without an assignment: a clear error on every road, and nothing is published", async () => {
    const { tool, system } = activate({ providers: [provider(ONE), provider(TWO)] });
    await expect(publishSocialMediaPostThroughSystem(post)).rejects.toThrow(AMBIGUOUS);
    await expect(getSocialMediaConnectorStatusThroughSystem()).rejects.toThrow(AMBIGUOUS);
    await expect(tool.handler(post)).rejects.toThrow(AMBIGUOUS);
    await expect(system.publishPost(post, { userId: "u-1" })).rejects.toThrow(AMBIGUOUS);
    expect(used).toEqual([]);
  });

  it("an assignment to a provider that is gone, with several left: the same error, never the first", async () => {
    activate({ providers: [provider(ONE), provider(TWO)], assigned: GONE });
    await expect(publishSocialMediaPostThroughSystem(post)).rejects.toThrow(AMBIGUOUS);
    expect(used).toEqual([]);
  });

  it("an assignment to a provider that is gone, with one left: the only one there is publishes", async () => {
    activate({ providers: [provider(ONE)], assigned: GONE });
    await publishSocialMediaPostThroughSystem(post);
    expect(used).toEqual([`publish:${ONE}`]);
  });

  it("the host names a provider that is not in its list: an error that names it, nothing published", async () => {
    activate({ providers: [provider(ONE)], answer: { kind: "chosen", providerId: GONE } });
    await expect(publishSocialMediaPostThroughSystem(post)).rejects.toThrow(
      `${PREFIX} the chosen social-media provider "${GONE}" is not among the active ` +
        'providers of the "social-post" capability. ' +
        "An administrator must activate that provider extension again, or choose another social-media provider.",
    );
    expect(used).toEqual([]);
  });

  it("no provider: the error says to install one", async () => {
    activate({ providers: [] });
    await expect(publishSocialMediaPostThroughSystem(post)).rejects.toThrow(
      `${PREFIX} no social-media provider is installed. ` +
        "An administrator must install and activate a social-media provider extension.",
    );
  });

  it("an older host without the method: the error says to update the host, and no provider is used", async () => {
    activate({ providers: [provider(ONE)], older: true });
    await expect(publishSocialMediaPostThroughSystem(post)).rejects.toThrow(
      `${PREFIX} cannot tell which social-media provider is chosen: this host is too old ` +
        "(it does not offer resolveChosenProvider, SDK ABI 2.6.0). " +
        "An administrator must update the host to a version that offers it.",
    );
    expect(used).toEqual([]);
  });

  it("the chosen provider has the wrong shape: the error names what is missing, no other provider is used", async () => {
    const broken = { packageName: TWO, impl: { definition: { connectorId: "two", name: "Two" }, publish: vi.fn() } };
    activate({ providers: [provider(ONE), broken], assigned: TWO });
    await expect(publishSocialMediaPostThroughSystem(post)).rejects.toThrow(
      `${PREFIX} the chosen social-media provider "${TWO}" does not implement the ` +
        "social-media provider contract (missing: getStatus). " +
        "An administrator must update that provider extension or choose another social-media provider.",
    );
    expect(used).toEqual([]);
  });
});

describe("a call that names a connector uses that one", () => {
  it("several providers and no assignment: the named connector publishes", async () => {
    const { tool } = activate({ providers: [provider(ONE), provider(TWO)] });
    await tool.handler({ ...post, connectorId: TWO });
    expect(used).toEqual([`publish:${TWO}`]);
  });

  it("an older host: the named connector publishes as before", async () => {
    activate({ providers: [provider(ONE), provider(TWO)], older: true });
    await publishSocialMediaPostThroughSystem(post, { connectorId: TWO });
    expect(used).toEqual([`publish:${TWO}`]);
  });
});

describe("an older build of this package in the same process", () => {
  const OLD_SLOT = Symbol.for("@cinatra-ai/social-media-connector:deps/v1");
  const slots = globalThis as unknown as Record<symbol, unknown>;

  it("neither build reads the routing the other one stored", async () => {
    const before = slots[OLD_SLOT];
    const old = { resolveConnectorId: () => "old" };
    try {
      slots[OLD_SLOT] = old;
      activate({ providers: [provider(ONE)] });
      expect(slots[OLD_SLOT]).toBe(old);

      // The older build starts again after this one.
      slots[OLD_SLOT] = { ...old };
      await publishSocialMediaPostThroughSystem(post);
      expect(used).toEqual([`publish:${ONE}`]);
    } finally {
      slots[OLD_SLOT] = before;
    }
  });
});
