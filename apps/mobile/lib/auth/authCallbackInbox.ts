/**
 * FASE A (correção, 2026-11-19) — "caixa de entrada" das URLs de `auth-callback`.
 *
 * CAUSA RAIZ que isto corrige (log do Supabase Auth, teste real no iPhone): o
 * `verify` do link deu sucesso uma única vez e o app NÃO chamou o Supabase
 * depois (nenhum `/user` nem `/token`) — a tela concluiu "inválido" sem tentar
 * criar a sessão. `Linking.useURL()` só enxerga a URL se já estiver montado
 * quando ela chega; com o app em segundo plano (a pessoa foi abrir o e-mail),
 * o evento `url` dispara ANTES da tela existir, e `getInitialURL()` só devolve a
 * URL de quando o app foi aberto do zero.
 *
 * Esta caixa é preenchida por um listener global registrado no início do app
 * (`authCallbackListener.ts`), que nunca perde o evento, e a tela lê dela — na
 * montagem OU depois, pela inscrição. A ordem entre "URL chega" e "tela monta"
 * deixa de importar.
 *
 * Código puro (sem React Native), pra ser testado fora do app. SEGURANÇA: a URL
 * contém token; fica só em memória e é descartada ao ser consumida — nunca é
 * gravada nem registrada em log.
 */

export function isAuthCallbackUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  // Só o "caminho" (antes de ? e #): evita casar "auth-callback" dentro de um valor de parâmetro.
  const path = url.split("#")[0]?.split("?")[0] ?? "";
  return /(^|[/:])auth-callback\/?$/.test(path);
}

export type AuthCallbackInbox = {
  /** Guarda a URL se for de `auth-callback` (ignora as outras) e avisa quem estiver inscrito. */
  remember: (url: string | null | undefined) => void;
  /** Lê a URL guardada SEM descartá-la (seguro de chamar em render, inclusive duas vezes no StrictMode). */
  peek: () => string | null;
  /** Devolve a URL guardada e a descarta (cada link é de uso único). */
  consume: () => string | null;
  /** Avisa quando uma URL nova chega depois da tela já estar montada. Retorna o cancelamento. */
  subscribe: (listener: (url: string) => void) => () => void;
};

export function createAuthCallbackInbox(): AuthCallbackInbox {
  let pending: string | null = null;
  const listeners = new Set<(url: string) => void>();

  return {
    remember(url) {
      if (!isAuthCallbackUrl(url)) return;
      pending = url;
      listeners.forEach((listener) => listener(url));
    },
    peek() {
      return pending;
    },
    consume() {
      const url = pending;
      pending = null;
      return url;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Instância única do app. */
export const authCallbackInbox = createAuthCallbackInbox();
