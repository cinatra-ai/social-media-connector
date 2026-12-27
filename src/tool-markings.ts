// The five tool markings of the MCP standard. Each call writes a new post
// to an outside network: not read-only, nothing existing is changed or
// removed, a repeated call posts again, and the system reached is open.
export const SOCIAL_MEDIA_PUBLISH_ANNOTATIONS = {
  title: "Publish a social media post",
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
