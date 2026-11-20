import { useEffect, useRef, useState } from "react";
import { View, ActivityIndicator, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import * as Linking from "expo-linking";
import { supabase } from "@/lib/supabase";
import { classifyAuthCallback, parseAuthCallbackUrl } from "@/lib/auth/authCallbackUrl";
import { Screen, Text } from "@/components/ui";
import { RecoveryLinkInvalid } from "@/components/auth/RecoveryLinkInvalid";
import { colors, spacing } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";

/**
 * FASE A (recuperação de senha, 2026-11-19) — destino de `seenlist://auth-callback`.
 *
 * CAUSA RAIZ que isto corrige: `forgot-password.tsx` pede ao Supabase um link
 * de volta pra `Linking.createURL("auth-callback")`, mas nenhuma rota com esse
 * nome existia — o Expo Router mostrava "Unmatched Route" e a senha nunca podia
 * ser trocada. O login Google usa a mesma URL de retorno, mas é capturado
 * direto por `WebBrowser.openAuthSessionAsync` e nunca chegava aqui.
 *
 * Fica dentro do grupo `(auth)` de propósito: grupos não entram na URL (o
 * caminho continua sendo `/auth-callback`) e, em `app/_layout.tsx`, a barra de
 * navegação já é escondida pra tudo que começa com `(auth)`.
 *
 * Decide pelo CONTEÚDO da URL (ver `lib/auth/authCallbackUrl.ts`), nunca por
 * "quem eu esperava que me chamasse":
 *  - erro do Supabase / dados faltando → "link inválido ou expirado";
 *  - fluxo implícito (`access_token` + `refresh_token`) → `setSession`;
 *  - fluxo PKCE (`code`) → `exchangeCodeForSession`;
 *  - sessão criada: recuperação → tela de nova senha; qualquer outra coisa
 *    (sobra do login Google) → entra no app normalmente.
 *
 * O token de recuperação é de USO ÚNICO: a URL é processada uma vez só
 * (`handledUrl`), mesmo que o efeito rode de novo.
 *
 * SEGURANÇA: nenhum log com a URL ou com valores de token.
 */
const NO_URL_TIMEOUT_MS = 4000;

export default function AuthCallbackScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const url = Linking.useURL();
  const handledUrl = useRef<string | null>(null);
  const mounted = useRef(true);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A URL inicial chega de forma assíncrona. Se nunca chegar (rota aberta sem
  // link, por exemplo), não deixa a pessoa presa no carregamento.
  useEffect(() => {
    if (url) return;
    const timer = setTimeout(() => {
      if (mounted.current) setInvalid(true);
    }, NO_URL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [url]);

  useEffect(() => {
    if (!url || handledUrl.current === url) return;
    handledUrl.current = url;

    async function process(currentUrl: string) {
      const action = classifyAuthCallback(parseAuthCallbackUrl(currentUrl));

      if (action.kind === "error" || action.kind === "invalid") {
        if (mounted.current) setInvalid(true);
        return;
      }

      let recovery = false;

      if (action.kind === "implicit") {
        const { error } = await supabase.auth.setSession({
          access_token: action.accessToken,
          refresh_token: action.refreshToken,
        });
        if (error) {
          console.warn("[auth-callback] Falha ao criar sessão a partir do link (implícito)");
          if (mounted.current) setInvalid(true);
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
            console.warn("[auth-callback] Falha ao trocar o código por sessão (PKCE)");
            if (mounted.current) setInvalid(true);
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
      if (mounted.current) setInvalid(true);
    });
  }, [url, router]);

  if (invalid) return <RecoveryLinkInvalid />;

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
