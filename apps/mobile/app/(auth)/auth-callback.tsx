import { useEffect, useRef, useState } from "react";
import { View, ActivityIndicator, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import * as Linking from "expo-linking";
import { supabase } from "@/lib/supabase";
import { classifyAuthCallback, parseAuthCallbackUrl } from "@/lib/auth/authCallbackUrl";
import { authCallbackInbox, isAuthCallbackUrl } from "@/lib/auth/authCallbackInbox";
import { Screen, Text } from "@/components/ui";
import { RecoveryLinkInvalid } from "@/components/auth/RecoveryLinkInvalid";
import { colors, spacing } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";

/**
 * FASE A (recuperação de senha, 2026-11-19) — destino de `seenlist://auth-callback`.
 *
 * CAUSA RAIZ original: `forgot-password.tsx` pede ao Supabase um link de volta
 * pra `Linking.createURL("auth-callback")`, mas nenhuma rota com esse nome
 * existia — o Expo Router mostrava "Unmatched Route". O login Google usa a mesma
 * URL de retorno, mas é capturado direto por `WebBrowser.openAuthSessionAsync` e
 * nunca chegava aqui.
 *
 * CORREÇÃO (mesmo dia, teste real no iPhone) — a primeira versão lia a URL só
 * com `Linking.useURL()`. Com o app em segundo plano (a pessoa foi abrir o
 * e-mail) a URL chega ANTES desta tela montar, o hook não a vê, e a tela
 * desistia em 4 s com "inválido" SEM chamar o Supabase (o log do Auth mostrou o
 * `verify` com sucesso e nenhuma chamada depois). Agora a URL vem da caixa de
 * entrada global (`authCallbackInbox`, preenchida por um listener registrado no
 * início do app), na montagem OU por inscrição; `useURL()` fica só como reserva.
 *
 * Fica dentro do grupo `(auth)`: grupos não entram na URL (o caminho continua
 * `/auth-callback`) e `app/_layout.tsx` já esconde a barra de navegação ali.
 *
 * Decide pelo CONTEÚDO da URL (ver `authCallbackUrl.ts`):
 *  - erro do Supabase / dados faltando → "link inválido" (com o motivo);
 *  - fluxo implícito (`access_token` + `refresh_token`) → `setSession`;
 *  - fluxo PKCE (`code`) → `exchangeCodeForSession`;
 *  - sessão criada: recuperação → tela de nova senha; senão → entra no app.
 *
 * O token é de USO ÚNICO: cada URL é processada uma vez só (`handledUrl`).
 * SEGURANÇA: nenhum log com a URL ou valores de token; o motivo mostrado é só
 * um código curto.
 */
const NO_URL_TIMEOUT_MS = 4000;

export default function AuthCallbackScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const hookUrl = Linking.useURL();
  const [inboxUrl, setInboxUrl] = useState<string | null>(() => authCallbackInbox.peek());
  const handledUrl = useRef<string | null>(null);
  const mounted = useRef(true);
  const [invalidReason, setInvalidReason] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // URL que chega com a tela já montada (app aberto/segundo plano).
  useEffect(() => authCallbackInbox.subscribe((incoming) => setInboxUrl(incoming)), []);

  const url = inboxUrl ?? (isAuthCallbackUrl(hookUrl) ? hookUrl : null);

  // Se nenhuma URL chegar (rota aberta sem link), não deixa a pessoa presa no carregamento.
  useEffect(() => {
    if (url) return;
    const timer = setTimeout(() => {
      if (mounted.current) setInvalidReason("no_url");
    }, NO_URL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [url]);

  useEffect(() => {
    if (!url || handledUrl.current === url) return;
    handledUrl.current = url;
    authCallbackInbox.consume(); // uso único — não reprocessa numa próxima abertura da tela
    setInvalidReason(null);

    async function process(currentUrl: string) {
      const action = classifyAuthCallback(parseAuthCallbackUrl(currentUrl));

      if (action.kind === "error") {
        if (mounted.current) setInvalidReason(`link_error:${action.code}`);
        return;
      }
      if (action.kind === "invalid") {
        if (mounted.current) setInvalidReason("no_tokens");
        return;
      }

      let recovery = false;

      if (action.kind === "implicit") {
        const { error } = await supabase.auth.setSession({
          access_token: action.accessToken,
          refresh_token: action.refreshToken,
        });
        if (error) {
          console.warn("[auth-callback] Falha ao criar sessão a partir do link (implícito)", error.message);
          if (mounted.current) setInvalidReason("session_failed");
          return;
        }
        recovery = action.isRecovery;
      } else {
        // PKCE: o Supabase avisa que é recuperação pelo evento PASSWORD_RECOVERY
        // (o `type` não vem na URL nesse fluxo).
        let sawRecoveryEvent = false;
        const { data: listener } = supabase.auth.onAuthStateChange((event) => {
          if (event === "PASSWORD_RECOVERY") sawRecoveryEvent = true;
        });
        try {
          const { error } = await supabase.auth.exchangeCodeForSession(action.code);
          if (error) {
            console.warn("[auth-callback] Falha ao trocar o código por sessão (PKCE)", error.message);
            if (mounted.current) setInvalidReason("exchange_failed");
            return;
          }
        } finally {
          listener.subscription.unsubscribe();
        }
        recovery = sawRecoveryEvent;
      }

      if (!mounted.current) return;
      router.replace(recovery ? "/(auth)/update-password" : "/(tabs)/series");
    }

    process(url).catch(() => {
      console.warn("[auth-callback] Erro inesperado ao tratar o link");
      if (mounted.current) setInvalidReason("unexpected");
    });
  }, [url, router]);

  if (invalidReason) return <RecoveryLinkInvalid detail={invalidReason} />;

  return (
    <Screen bottomInset padded={false}>
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
        <Text variant="muted">{t("auth.recovery.verifying")}</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
  },
});
