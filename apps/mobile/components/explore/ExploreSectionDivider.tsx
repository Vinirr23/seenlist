import { StyleSheet, View } from "react-native";
import { colors, spacing } from "@/lib/theme";

/**
 * NOVO (2026-12-10, a pedido — "coloque aquelas linhas que tem na tela de
 * detalhes dos títulos separando cada parte", mockup opção B aprovada) —
 * linha entre as seções de Explorar, mesma receita das telas de detalhe
 * (`app/series/[id].tsx`/`app/movies/[id].tsx`: 1px em `colors.border`),
 * com a margem lateral de 16 da tela. Ritmo 24 / linha / 24: os 24 de
 * cima vêm da margem de baixo da seção anterior (carrossel com
 * `sectionGap={24}`, `GenreChips`, card do jogo); os 24 de baixo são
 * daqui.
 *
 * Quem usa põe a linha ANTES de cada seção (menos a primeira), dentro da
 * mesma condição que mostra a seção — assim uma seção oculta nunca deixa
 * duas linhas seguidas.
 */
export function ExploreSectionDivider() {
  return <View style={styles.line} />;
}

const styles = StyleSheet.create({
  line: {
    height: 1,
    backgroundColor: colors.border,
    marginHorizontal: spacing.md,
    marginBottom: spacing.lg,
  },
});
