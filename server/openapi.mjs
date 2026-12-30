// The HTTP API described for agents that import OpenAPI instead of MCP.
export function openApi(tools, origin, version) {
  return {
    openapi: "3.1.0",
    info: { title: "Daymark", version, description: "Daymark tasks, projects, notes, Order, diary and reminders. Send the connection password, or a token from POST /oauth/device, as a Bearer token. The steps are at /api/agent/v1." },
    servers: [{ url: origin }],
    security: [{ password: [] }],
    components: { securitySchemes: { password: { type: "http", scheme: "bearer", description: "The Daymark connection password, or the access_token an agent received." } } },
    paths: Object.fromEntries(tools.map((tool) => [`/api/agent/v1/tools/${tool.name}`, {
      post: {
        operationId: tool.name,
        summary: tool.title,
        description: tool.description,
        requestBody: { required: true, content: { "application/json": { schema: tool.inputSchema } } },
        responses: {
          200: { description: "Done", content: { "application/json": { schema: { type: "object" } } } },
          401: { description: "The password or token is missing or wrong; the message says how to get one" },
          422: { description: "The request cannot be carried out; the message says why" },
        },
      },
    }])),
  };
}
