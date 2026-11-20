import { useState } from "react";
import { View, KeyboardAvoidingView, ScrollView, Platform, ActivityIndicator, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth/AuthProvider";
import { Screen, Text, Input, Button } from "@/components/ui";
import { AuthBrand } from "@/components/auth/AuthBrand";
import { RecoveryLinkInvalid } from "@/components/auth/RecoveryLinkInvalid";
import { colors, spacing } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";

/**
 * FASE A (recuperação de senha, 2026-11-19) — "definir nova senha", a metade
 * que faltava depois de `forgot-password.tsx` (ver `auth-callback.tsx`).
 *
 * Só funciona com a sessão de recuperação criada por `auth-callback.tsx`: sem
 * sessão, mostra "link inválido ou expirado" em vez de um formulário que
 * falharia no fim. Mesma regra de senha do resto do app (mínimo 8 e as duas
 * iguais) e a mesma chamada do web e de `lib/settings.ts`:
 * `supabase.auth.updateUser({ password })` — a sessão de recuperação já é uma
 * sessão completa, então depois de salvar vai direto pro app, sem novo login.
 *
 * Os textos de validação usam `t()` (os de `lib/settings.ts` são fixos em
 * português e não foram tocados).
 */
export default function UpdatePasswordScreen() {
  const router = useRouter();
  const { session, loading: authLoading } = useAuth();
  const { t } = useTranslation();

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    if (password.length < 8) {
      setError(t("auth.passwordTooShort"));
      return;
    }
    if (password !== confirmPassword) {
      setError(t("auth.passwordsDontMatch"));
      return;
    }

    setError(null);
    setSaving(true);
    const { error: updateError } = await supabase.auth.updateUser({ password });
    setSaving(false);

    if (updateError) {
      // Só o código/mensagem do erro — nunca a senha.
      console.warn("[update-password] Falha ao salvar a senha nova", updateError.message);
      const code = "code" in updateError ? updateError.code : undefined;
      setError(code === "same_password" ? t("auth.samePasswordError") : t("auth.updatePasswordError"));
      return;
    }

    router.replace("/(tabs)/series");
  }

  if (authLoading) {
    return (
      <Screen bottomInset padded={false}>
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      </Screen>
    );
  }

  if (!session) return <RecoveryLinkInvalid detail="no_session" />;

  return (
    <Screen bottomInset padded={false}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.flex}>
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <View style={styles.content}>
            <AuthBrand compact />

            <View>
              <Text variant="title">{t("auth.setNewPasswordTitle")}</Text>
              <Text variant="muted" style={styles.subtitle}>
                {t("auth.setNewPasswordSubtitle")}
              </Text>
            </View>

            <View style={styles.form}>
              <Input
                label={t("auth.newPassword")}
                placeholder={t("auth.passwordMinChars")}
                secureTextEntry
                autoCapitalize="none"
                autoComplete="new-password"
                textContentType="newPassword"
                value={password}
                onChangeText={setPassword}
                editable={!saving}
              />
              <Input
                label={t("auth.confirmNewPassword")}
                placeholder={t("auth.repeatPassword")}
                secureTextEntry
                autoCapitalize="none"
                autoComplete="new-password"
                textContentType="newPassword"
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                editable={!saving}
              />
              {!!error && <Text variant="error">{error}</Text>}
              <Button onPress={handleSave} loading={saving}>
                {t("auth.savePassword")}
              </Button>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: spacing.md,
  },
  content: {
    gap: spacing.lg,
  },
  subtitle: {
    marginTop: spacing.xs,
  },
  form: {
    gap: spacing.md,
  },
});
