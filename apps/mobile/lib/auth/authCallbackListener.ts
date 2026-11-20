import * as Linking from "expo-linking";
import { authCallbackInbox } from "@/lib/auth/authCallbackInbox";

/**
 * FASE A (correção, 2026-11-19) — registra, uma única vez e já no início do
 * app, o recebimento de links `seenlist://auth-callback...`. Importado por
 * `AuthProvider.tsx` (que vive no layout raiz) só pelo efeito colateral — ver
 * `authCallbackInbox.ts` pro porquê.
 *
 * Cobre os dois jeitos de o link chegar:
 *  - app FECHADO que o link abriu: `getInitialURL()`;
 *  - app já rodando (segundo plano/aberto): evento `url`.
 */
Linking.getInitialURL()
  .then((url) => authCallbackInbox.remember(url))
  .catch(() => {
    // Sem URL inicial legível — a tela mostra o motivo se isso importar.
  });

Linking.addEventListener("url", ({ url }) => authCallbackInbox.remember(url));
