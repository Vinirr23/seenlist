import { useEffect, useRef } from "react";
import { Alert, Animated, BackHandler, Image, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text, Button, Glass } from "@/components/ui";
import { colors, spacing, scrim } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { usePremium } from "@/lib/premium/PremiumProvider";
import { useBackup } from "@/lib/premium/backup/BackupProvider";
import { backupText, type BackupStringKey } from "@/lib/premium/backup/backupStrings";

const TICKET = require("@/assets/images/premium-icon.png");

/**
 * Escolha OBRIGATÓRIA da 1ª conexão do Google Drive quando já existe backup:
 * recuperar a biblioteca antiga ou continuar com a atual. Montado na raiz do app
 * (não só na tela Premium) para que, enquanto a escolha estiver pendente, ela
 * reapareça em qualquer abertura do app — o backup automático nunca fica parado sem o usuário perceber.
 *
 * Não é um <Modal> nativo: é uma camada própria por cima do app, sem toque-fora, sem gesto de
 * fechar e com o botão voltar do Android bloqueado. Só some quando a escolha é concluída
 * (`awaitingDecision` vira false no BackupProvider).
 */
export function BackupDecisionSheet() {
  const insets = useSafeAreaInsets();
  const { locale } = useTranslation();
  const { isPremium } = usePremium();
  const bk = useBackup();
  const bt = (key: BackupStringKey) => backupText(locale, key);
  const visible = isPremium && bk.connected && bk.awaitingDecision;
  const busy = bk.busy !== "idle";
  const slide = useRef(new Animated.Value(320)).current;

  useEffect(() => {
    if (!visible) {
      slide.setValue(320);
      return;
    }
    Animated.timing(slide, { toValue: 0, duration: 260, useNativeDriver: true }).start();
    // Botão voltar do Android: engole o evento enquanto a escolha estiver pendente.
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, [visible, slide]);

  // Restauração concluída: a mensagem de sucesso ("feche e abra o app…") precisa ser vista mesmo
  // que o usuário não esteja na tela Premium, então é mostrada uma vez quando a escolha termina.
  const wasPending = useRef(false);
  useEffect(() => {
    if (wasPending.current && !bk.awaitingDecision && bk.message?.kind === "success") {
      Alert.alert(bk.message.text);
    }
    wasPending.current = bk.awaitingDecision;
  }, [bk.awaitingDecision, bk.message]);

  if (!visible) return null;

  return (
    <View
      style={styles.overlay}
      onStartShouldSetResponder={() => true} // engole toques: nada atrás da camada fica clicável
      accessibilityViewIsModal
      importantForAccessibility="yes"
    >
      <Animated.View style={{ transform: [{ translateY: slide }] }}>
        <Glass style={[styles.sheet, { paddingBottom: spacing.lg + insets.bottom }]} variant="dark">
          <View style={styles.handle} />
          <View style={styles.row}>
            <View style={styles.text}>
              <Text style={styles.title}>{bt("foundTitle")}</Text>
            </View>
            <Image source={TICKET} style={styles.ticket} accessible={false} />
          </View>
          <Text variant="muted" style={styles.body}>
            {bt("foundBody")}
          </Text>
          <View style={styles.actions}>
            <Button onPress={() => void bk.restoreFromDrive()} loading={bk.busy === "restore"} disabled={busy}>
              {bt("foundRecover")}
            </Button>
            <Text variant="muted" style={styles.hint}>
              {bt("foundRecoverHint")}
            </Text>
            <Button variant="outline" onPress={() => void bk.keepCurrentLibrary()} disabled={busy}>
              {bt("foundKeep")}
            </Button>
            <Text variant="muted" style={styles.hint}>
              {bt("foundKeepHint")}
            </Text>
            {bk.message?.kind === "error" && <Text style={styles.error}>{bk.message.text}</Text>}
          </View>
        </Glass>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: "flex-end", backgroundColor: scrim.modal, zIndex: 1000, elevation: 1000 },
  sheet: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: "rgba(232,163,61,0.3)",
  },
  handle: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.2)", marginBottom: spacing.md },
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingHorizontal: spacing.sm },
  text: { flex: 1, minWidth: 0 },
  title: { fontSize: 20, lineHeight: 25, fontWeight: "700" },
  ticket: { width: 104, aspectRatio: 828 / 632, transform: [{ rotate: "-6deg" }] },
  body: { fontSize: 14, lineHeight: 20, paddingHorizontal: spacing.sm, marginTop: spacing.sm },
  actions: { gap: spacing.xs, marginTop: spacing.md },
  hint: { fontSize: 12, textAlign: "center", marginBottom: spacing.xs },
  error: { fontSize: 13, color: colors.danger, textAlign: "center", marginTop: spacing.xs },
});
