import { Pressable, StyleSheet, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { Text, Glass } from "@/components/ui";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { colors, elevation, fontSize, radius, spacing } from "@/lib/theme";

/**
 * NOVO (a pedido, 2026-12-10 — "em explorar, quando aperto na parte de
 * pesquisar e tem pesquisas lá, ao invés de abrir um sheet por cima, vai
 * afastando os cards pra baixo" + "ao invés de um (x) em cada pesquisa,
 * quero um 'limpar tudo'", mockup aprovado) — painel de pesquisas recentes
 * que FLUTUA por cima da tela, em vez de entrar no fluxo e empurrar os cards.
 *
 * CAUSA RAIZ do empurrão: o painel morava dentro de `SearchBar`, em fluxo
 * normal (`View` comum logo abaixo da caixa), então tudo o que vem depois na
 * coluna descia junto. Também não dava pra só trocar por `position:
 * "absolute"` lá dentro: no Android um filho que passa dos limites do pai
 * NÃO recebe toque (o pai é só a caixa de busca). Por isso o painel é
 * renderizado por `explore.tsx`, como irmão do conteúdo e filho da tela
 * inteira (`top` = borda de baixo da área de busca, medida lá).
 *
 * O fundo escurecido (`scrim`) cobre o resto da tela; tocar nele fecha o
 * painel. A sombra mora num `View` de fora e o recorte arredondado do vidro
 * num de dentro (mesma regra do botão "Escolhe pra mim": no Android,
 * `elevation` + `overflow: hidden` + `borderRadius` no MESMO view vaza cantos).
 */

export interface SearchHistoryPanelState {
  terms: string[];
  onSelect: (term: string) => void;
  onClearAll: () => void;
  onDismiss: () => void;
}

export function SearchHistoryPanel({
  terms,
  onSelect,
  onClearAll,
  onDismiss,
  top,
}: SearchHistoryPanelState & { top: number }) {
  const { t } = useTranslation();
  return (
    <>
      <Pressable
        style={[styles.scrim, { top }]}
        onPress={onDismiss}
        accessibilityRole="button"
        accessibilityLabel={t("search.closeRecent")}
      />
      <View style={[styles.shadow, { top }]}>
        <Glass style={styles.panel}>
          <View style={styles.header}>
            <Text variant="muted" style={styles.label}>
              {t("search.recentSearches").toUpperCase()}
            </Text>
            <Pressable onPress={onClearAll} hitSlop={10} accessibilityRole="button">
              <Text style={styles.clearAll}>{t("search.clearAll")}</Text>
            </Pressable>
          </View>
          {terms.map((term) => (
            <Pressable key={term} style={styles.row} onPress={() => onSelect(term)} accessibilityRole="button">
              <Feather name="clock" size={14} color={colors.muted} />
              <Text numberOfLines={1} style={styles.term}>
                {term}
              </Text>
            </Pressable>
          ))}
        </Glass>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  scrim: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(7,9,13,0.55)",
    zIndex: 20,
  },
  shadow: {
    position: "absolute",
    left: spacing.md,
    right: spacing.md,
    zIndex: 21,
    borderRadius: radius.md,
    shadowColor: elevation.high.shadowColor,
    shadowOpacity: elevation.high.shadowOpacity,
    shadowRadius: elevation.high.shadowRadius,
    shadowOffset: elevation.high.shadowOffset,
    elevation: elevation.high.elevation,
  },
  // Base ESCURA (`rgba(20,22,30,…)`) — painel flutuante sobre conteúdo, precisa esconder o que passa por baixo (igual ao painel antigo, só um pouco mais opaco por causa do fundo escurecido).
  panel: {
    backgroundColor: "rgba(20,22,30,0.92)",
    borderRadius: radius.md,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
  },
  label: {
    fontSize: fontSize.xxs,
    letterSpacing: 0.5,
  },
  clearAll: {
    fontSize: fontSize.xs,
    fontWeight: "800",
    color: colors.primary,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 1,
  },
  term: {
    flex: 1,
  },
});
