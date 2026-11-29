import { cookies } from "next/headers";

// Anonymous identity: proxy.ts gives every visitor a random id in this cookie.
export const SESSION_COOKIE = "hsh_session";

export async function getSessionId(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}
