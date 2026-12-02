import { env } from "cloudflare:workers";
import { getChatGPTUser } from "../../../chatgpt-auth";
import { interpretPlaylistRequest, PlaylistInterpreterError } from "../../../../lib/playlist-interpreter";

export const dynamic = "force-dynamic";

const ERROR_STATUSES = {
  invalid_request: 400,
  not_configured: 503,
  invalid_response: 502,
  refused: 422,
  rate_limited: 429,
  quota_exhausted: 503,
  timeout: 504,
  unavailable: 502,
} as const;

const RESPONSE_HEADERS = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  const user = await getChatGPTUser();
  if (!user) return Response.json({ error: "Sign in to describe a playlist." }, { status: 401, headers: RESPONSE_HEADERS });

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return Response.json({ error: "Send a JSON object containing your playlist description.", code: "invalid_request" }, { status: 400, headers: RESPONSE_HEADERS });
  }

  const runtime = env as unknown as Record<string, unknown>;

  try {
    const interpretation = await interpretPlaylistRequest(input, {
      apiKey: typeof runtime.OPENAI_API_KEY === "string" ? runtime.OPENAI_API_KEY : undefined,
      model: typeof runtime.OPENAI_MODEL === "string" ? runtime.OPENAI_MODEL : undefined,
    });
    return Response.json(interpretation, { headers: RESPONSE_HEADERS });
  } catch (error) {
    if (error instanceof PlaylistInterpreterError) {
      return Response.json({ error: error.message, code: error.code }, { status: ERROR_STATUSES[error.code], headers: RESPONSE_HEADERS });
    }
    console.error("Playlist interpretation failed", { code: "unavailable" });
    return Response.json({ error: "The playlist builder is temporarily unavailable.", code: "unavailable" }, { status: 502, headers: RESPONSE_HEADERS });
  }
}
