// JSON request bodies of the launcher API are small; anything bigger is refused before parsing.
export const MAX_JSON_BODY = 4096;

/** The parsed JSON object, or null when the body is too big, not JSON, or not an object. */
export async function readJsonBody<T extends object>(request: Request, max = MAX_JSON_BODY): Promise<T | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > max) return null;
  let text: string;
  try { text = await request.text(); } catch { return null; }
  if (text.length > max) return null;
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as T : null;
  } catch {
    return null;
  }
}
