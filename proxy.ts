import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "./lib/session.ts";

// Ensure every visitor has an anonymous session id before any page or API route runs.
export function proxy(request: NextRequest) {
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next();

  const sessionId = crypto.randomUUID();
  // Also add it to this request, so the very first page render already sees it.
  request.cookies.set(SESSION_COOKIE, sessionId);
  const response = NextResponse.next({ request: { headers: request.headers } });
  response.cookies.set(SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
