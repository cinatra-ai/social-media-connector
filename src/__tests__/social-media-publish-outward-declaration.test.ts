import { describe, it, expect, vi } from "vitest";
import { z } from "zod";

// `register.ts` and the facade import `server-only`, which throws outside a
// Next bundle.
vi.mock("server-only", () => ({}));
// The facade is not under test: registration only wires it.
vi.mock("../facade", () => ({
  configureSocialMediaSystem: vi.fn(),
  publishSocialMediaPostThroughSystem: vi.fn(),
}));

import { publishSocialMediaPostThroughSystem } from "../facade";
import { register } from "../register";

function ctxRegistration(): Record<string, unknown> {
  const tools: Array<Record<string, unknown>> = [];
  register({
    capabilities: { resolveProviders: () => [], registerProvider: vi.fn() },
    mcp: { registerTool: (registration: Record<string, unknown>) => tools.push(registration) },
    authSession: { getActor: async () => ({ userId: "u-1", organizationId: "o-1" }) },
  } as never);
  expect(tools).toHaveLength(1);
  return tools[0];
}

// cinatra#3745: a tool that publishes on a person's behalf declares `outward`
// on its registration, so the host holds each call of it in an agent run for
// the person's recorded decision. `social_media_publish` takes free text and
// no stored item, so its declaration names no subject: it is exactly `{}`.
describe("social_media_publish declares that it acts outward (cinatra#3745)", () => {
  it("register(ctx) registers social_media_publish with outward: {}", () => {
    const tools: Array<Record<string, unknown>> = [];
    const ctx = {
      capabilities: {
        resolveProviders: () => [],
        registerProvider: vi.fn(),
      },
      mcp: {
        registerTool: (registration: Record<string, unknown>) => {
          tools.push(registration);
        },
      },
      authSession: { getActor: async () => null },
    };

    register(ctx as never);

    expect(tools.map((t) => t.name)).toEqual(["social_media_publish"]);
    expect("outward" in tools[0]).toBe(true);
    expect(tools[0].outward).toEqual({});
  });
});

// cinatra#5738: `register(ctx)` names `outward` as a property instead of
// spreading it in. The registered object must stay what the spread form built:
// the same keys in the same order, the same values, and a handler that makes
// the same call.
describe("register(ctx) registers social_media_publish as one plain tool object (cinatra#5738)", () => {
  // The object of the earlier form, built from the same parts: the literal
  // name and description, the same input schema, the spread constant, and the
  // registered handler.
  const SPREAD_CONSTANT = { outward: {} };
  const annotations = {
    title: "Publish a social media post",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  };
  const description =
    "Publish a single social-media post via the social-media provider chosen for " +
    "this instance (or an explicit connectorId override). Provider-agnostic wrapper " +
    "over the social-post capability \u2014 works with any provider the operator installs.";
  const inputSchema = z.object({
    accountId: z.string().min(1),
    destinationType: z.enum(["member", "organization"]),
    destinationId: z.string().min(1),
    content: z.string().min(1),
    connectorId: z.string().optional(),
  });

  it("carries exactly the fields of the spread form, with equal values", () => {
    const registered = ctxRegistration();
    const before: Record<string, unknown> = {
      name: "social_media_publish",
      description,
      inputSchema,
      ...SPREAD_CONSTANT,
      annotations,
      handler: registered.handler,
    };

    expect(Reflect.ownKeys(registered)).toEqual(Reflect.ownKeys(before));
    expect(Reflect.ownKeys(registered)).toEqual([
      "name",
      "description",
      "inputSchema",
      "outward",
      "annotations",
      "handler",
    ]);
    expect(registered.name).toBe(before.name);
    expect(registered.description).toBe(before.description);
    expect(z.toJSONSchema(registered.inputSchema as z.ZodType)).toEqual(z.toJSONSchema(inputSchema));
    expect(Object.prototype.hasOwnProperty.call(registered, "outward")).toBe(true);
    expect(registered.outward).toStrictEqual(before.outward);
    expect(typeof registered.handler).toBe("function");
  });

  it("keeps the handler's call to the facade", async () => {
    const publish = vi.mocked(publishSocialMediaPostThroughSystem);
    publish.mockReset();
    publish.mockResolvedValue({ ok: true } as never);
    const handler = ctxRegistration().handler as (input: unknown) => Promise<unknown>;

    await expect(
      handler({
        accountId: "a-1",
        destinationType: "member",
        destinationId: "d-1",
        content: "hello",
        connectorId: "linkedin",
      }),
    ).resolves.toEqual({ ok: true });
    expect(publish).toHaveBeenCalledWith(
      { accountId: "a-1", destinationType: "member", destinationId: "d-1", content: "hello" },
      { connectorId: "linkedin", userId: "u-1", orgId: "o-1" },
    );
  });
});

// The five tool markings of the MCP standard. The values are pinned here, so a
// changed marking shows up.
describe("social_media_publish declares the five tool markings", () => {
  it("is a write that only adds, is not idempotent and reaches an outside network", () => {
    expect(ctxRegistration().annotations).toStrictEqual({
      title: "Publish a social media post",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
  });
});
