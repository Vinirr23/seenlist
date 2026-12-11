import { useCallback, useEffect, useState } from "react";
import { View, TextInput, Pressable, StyleSheet, Keyboard } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useDebouncedValue } from "@seenlist/hooks";
import { addSearchHistoryTerm, clearSearchHistory, readSearchHistory } from "@/lib/search";
import { Glass } from "@/components/ui";
import type { SearchHistoryPanelState } from "@/components/explore/SearchHistoryPanel";
import { ChristmasLights } from "@/components/christmas/ChristmasLights";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { colors, radius, spacing, fontSize } from "@/lib/theme";

const DEBOUNCE_MS = 400;

/**
 * TASK-094 (Explorar nativa) — porta de `SearchBar.tsx` do web.
 * `onBlur` usa um pequeno atraso antes de esconder o histórico (em
 * vez do truque `onMouseDown` do web, que não existe em RN) — dá
 * tempo do toque num item do histórico ser processado antes da
 * lista sumir.
 */
export function SearchBar({
  onDebouncedChange,
  onHistoryPanelChange,
}: {
  onDebouncedChange: (value: string) => void;
  /**
   * NOVO (2026-12-10) — o painel de pesquisas recentes NÃO é mais desenhado
   * aqui dentro (em fluxo, empurrava os cards pra baixo; ver
   * `SearchHistoryPanel.tsx`): esta barra só diz à tela QUANDO mostrar e o
   * que fazer em cada toque — `null` = esconder.
   */
  onHistoryPanelChange: (panel: SearchHistoryPanelState | null) => void;
}) {
  const [value, setValue] = useState("");
  const [focused, setFocused] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const debounced = useDebouncedValue(value, DEBOUNCE_MS);
  const { t } = useTranslation();

  useEffect(() => {
    readSearchHistory().then(setHistory);
  }, []);

  useEffect(() => {
    onDebouncedChange(debounced);
    if (debounced.trim()) {
      addSearchHistoryTerm(debounced).then(setHistory);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  function handleClear() {
    setValue("");
    onDebouncedChange("");
  }

  const handleClearAllHistory = useCallback(() => {
    setHistory([]);
    clearSearchHistory();
  }, []);

  const handleDismissHistory = useCallback(() => {
    // Tirar o foco do campo fecha o painel (o `onBlur` abaixo desliga `focused`).
    Keyboard.dismiss();
    setFocused(false);
  }, []);

  const showHistory = focused && !value && history.length > 0;

  useEffect(() => {
    onHistoryPanelChange(
      showHistory
        ? { terms: history, onSelect: setValue, onClearAll: handleClearAllHistory, onDismiss: handleDismissHistory }
        : null
    );
  }, [showHistory, history, handleClearAllHistory, handleDismissHistory, onHistoryPanelChange]);

  // Ao sair da tela, nunca deixa um painel "órfão" aberto.
  useEffect(() => () => onHistoryPanelChange(null), [onHistoryPanelChange]);

  return (
    <View>
      {/*
        * PORTE DO WEB (2026-09-04, "vidro que falta") — a caixa de busca
        * e o painel de histórico viraram vidro (web, `SearchBar.tsx`:
        * "antes era opaca (`border-border bg-surface`)"). O `TextInput`
        * por dentro continua transparente — campo de formulário não
        * recebe vidro. O painel de histórico, no web, é o "painel
        * escuro translúcido" (base `rgba(20,22,30,0.85)` em vez do
        * branco 10% dos cartões) — reproduzido aqui com o mesmo valor
        * como `backgroundColor` do `Glass`, que fica abaixo do
        * gradiente branco, igual à ordem de camadas do CSS.
        */}
      <Glass style={styles.inputRow}>
        <Feather name="search" size={16} color={colors.muted} />
        <TextInput
          style={styles.input}
          value={value}
          onChangeText={setValue}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          placeholder={t("search.placeholder")}
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
        />
        {!!value && (
          <Pressable onPress={handleClear} hitSlop={8}>
            <Feather name="x" size={16} color={colors.muted} />
          </Pressable>
        )}
      </Glass>
      {/* NATAL 2026 — pisca-pisca no topo da caixa de busca (só na temporada). */}
      <ChristmasLights />
    </View>
  );
}

const styles = StyleSheet.create({
  // CORREÇÃO (2026-09-04, "vidro que falta") — fundo/borda sólidos
  // removidos (vira `<Glass>`). Raio segue `radius.md`: o web usa
  // `rounded-lg` aqui, não o `rounded-2xl` dos cartões.
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  input: {
    flex: 1,
    fontSize: fontSize.sm,
    color: colors.text,
  },
});
