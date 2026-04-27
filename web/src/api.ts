const TOKEN_KEY = "chikabot-gateway-token";

export function getGatewayToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setGatewayToken(token: string): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* private mode */
  }
}

export function clearGatewayToken(): void {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* */
  }
}

/** Attach Bearer session when a gateway password is configured. */
export async function authFetch(
  input: string,
  init?: RequestInit
): Promise<Response> {
  const t = getGatewayToken();
  const headers = new Headers(init?.headers);
  if (t) {
    headers.set("Authorization", `Bearer ${t}`);
  }
  return fetch(input, { ...init, headers });
}
