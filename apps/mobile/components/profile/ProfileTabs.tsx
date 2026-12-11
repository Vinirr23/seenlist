import { View, StyleSheet } from "react-native";
import { SlidingTabs } from "@/components/ui";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { spacing } from "@/lib/theme";

export type ProfileTab = "overview" | "lists" | "series" | "movies";

/**
 * Seletor de abas do Perfil (Visão geral / Listas / Séries / Filmes).
 * Mesma cápsula deslizante do `HomeTabs` (`SlidingTabs`, genérico), só
 * com 4 opções em vez de 2 e sempre no tom âmbar. Os rótulos "Séries" e
 * "Filmes" reaproveitam `nav.series`/`nav.movies` (mesmas chaves da
 * barra de navegação).
 */
export function ProfileTabs({ active, onChange }: { active: ProfileTab; onChange: (tab: ProfileTab) => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.wrapper}>
      <SlidingTabs
        active={active}
        onChange={onChange}
        fullWidth
        options={[
          { value: "overview", label: t("profile.tab.overview") },
          { value: "lists", label: t("profile.tab.lists") },
          { value: "series", label: t("nav.series") },
          { value: "movies", label: t("nav.movies") },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Borda de tela de 16px (padrão do app). O respiro de baixo vem do
  // `marginTop` de cada aba (`section`/`sectionsWrapper`, spacing.lg).
  wrapper: {
    paddingHorizontal: spacing.md,
    marginTop: spacing.lg,
  },
});
