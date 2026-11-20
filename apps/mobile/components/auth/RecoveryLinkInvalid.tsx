import { View, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { Screen, Text, Button } from "@/components/ui";
import { AuthBrand } from "@/components/auth/AuthBrand";
import { spacing } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";

/**
 * FASE A (recuperação de senha, 2026-11-19) — tela mostrada quando o link de
 * redefinição não serve (expirado, já usado, cortado, ou a pessoa chegou em
 * "definir nova senha" sem sessão de recuperação). Sempre dá um caminho de
 * saída: pedir um link novo.
 */
export function RecoveryLinkInvalid() {
  const router = useRouter();
  const { t } = useTranslation();

  return (
    <Screen bottomInset padded={false}>
      <View style={styles.content}>
        <AuthBrand compact />
        <View style={styles.texts}>
          <Text variant="title">{t("auth.recovery.invalidTitle")}</Text>
          <Text variant="muted">{t("auth.recovery.invalidBody")}</Text>
        </View>
        <Button onPress={() => router.replace("/(auth)/forgot-password")}>{t("auth.recovery.requestNew")}</Button>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    gap: spacing.lg,
  },
  texts: {
    gap: spacing.xs,
  },
});
