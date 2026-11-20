/**
 * FASE A (recuperação de senha, 2026-11-19) — leitura e classificação da URL
 * que o Supabase manda de volta pro app (`seenlist://auth-callback...`) depois
 * que a pessoa toca no link do e-mail de redefinição.
 *
 * Código puro, sem nada de React Native, pra poder ser testado fora do app.
 *
 * O Supabase pode devolver os dados no FRAGMENTO (`#access_token=...`, fluxo
 * implícito) ou na QUERY (`?code=...`, fluxo PKCE; erros também podem vir de
 * qualquer um dos dois). Junta os dois, igual `extractTokensFromUrl()` de
 * `AuthProvider.tsx`, em vez de assumir um formato só. O fragmento vence a
 * query quando a mesma chave aparece nos dois.
 *
 * SEGURANÇA: nunca registrar a URL nem os valores de token em log.
 */

export type AuthCallbackParams = {
  code: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  type: string | null;
  error: string | null;
  errorCode: string | null;
  errorDescription: string | null;
};

export function parseAuthCallbackUrl(url: string): AuthCallbackParams {
  const params = new URLSearchParams();

  const hashIndex = url.indexOf("#");
  const beforeHash = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const afterHash = hashIndex === -1 ? "" : url.slice(hashIndex + 1);

  const queryIndex = beforeHash.indexOf("?");
  if (queryIndex !== -1) {
    new URLSearchParams(beforeHash.slice(queryIndex + 1)).forEach((value, key) => params.set(key, value));
  }
  if (afterHash) {
    new URLSearchParams(afterHash).forEach((value, key) => params.set(key, value));
  }

  const read = (key: string): string | null => {
    const value = params.get(key);
    return value && value.length > 0 ? value : null;
  };

  return {
    code: read("code"),
    accessToken: read("access_token"),
    refreshToken: read("refresh_token"),
    type: read("type"),
    error: read("error"),
    errorCode: read("error_code"),
    errorDescription: read("error_description"),
  };
}

export type AuthCallbackAction =
  /** O Supabase avisou que o link falhou (expirado, já usado...). Nunca tentar criar sessão. */
  | { kind: "error"; code: string }
  /** Fluxo PKCE — trocar `code` por sessão. */
  | { kind: "pkce"; code: string }
  /** Fluxo implícito — `setSession` com os dois tokens. `isRecovery` vem do `type=recovery`. */
  | { kind: "implicit"; accessToken: string; refreshToken: string; isRecovery: boolean }
  /** Faltam dados — URL corrompida, cortada ou aberta sem querer. */
  | { kind: "invalid" };

export function classifyAuthCallback(params: AuthCallbackParams): AuthCallbackAction {
  if (params.error || params.errorCode || params.errorDescription) {
    // Só o CÓDIGO (ex.: "otp_expired") — nunca a descrição livre nem token.
    return { kind: "error", code: params.errorCode ?? params.error ?? "unknown" };
  }

  // Os dois tokens têm de vir juntos: com um só, `setSession` falharia de um
  // jeito pouco claro — melhor tratar como link inválido.
  if (params.accessToken && params.refreshToken) {
    return {
      kind: "implicit",
      accessToken: params.accessToken,
      refreshToken: params.refreshToken,
      isRecovery: params.type === "recovery",
    };
  }
  if (params.code) return { kind: "pkce", code: params.code };
  return { kind: "invalid" };
}
