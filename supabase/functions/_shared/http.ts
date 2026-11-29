/** A JSON response. `headers` is for the one endpoint a browser calls. */
export function json(status: number, body: unknown, headers?: HeadersInit): Response {
  return Response.json(body, { status, headers });
}
