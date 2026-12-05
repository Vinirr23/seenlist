import { View, StyleSheet } from "react-native";
import { SlidingTabs } from "@/components/ui";
import { ChristmasLights } from "@/components/christmas/ChristmasLights";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { spacing } from "@/lib/theme";

export type HomeTab = "minha-lista" | "em-breve";

/**
 * Fina camada sobre `SlidingTabs` (genérico, `components/ui/`) — só
 * resolve os rótulos traduzidos, fixa as duas opções certas, e
 * mantém o espaçamento próprio que as duas telas que usam isto
 * (`series/index.tsx`, `movies.tsx`) esperam de fora — os dois
 * lugares só dão `paddingTop`, contam com este componente pro
 * padding horizontal e margem de baixo (por isso não dava pra tirar
 * esse `wrapper` na hora de generalizar: sem ele, a trilha ficaria
 * colada na borda da tela).
 *
 * A lógica de cápsula deslizante em si mora só em `SlidingTabs`, pra
 * não duplicar (mesmo padrão reaproveitado em `explore.tsx`, que
 * tinha uma cópia local desatualizada até ser achada e migrada).
 */
export function HomeTabs({ active, onChange }: { active: HomeTab; onChange: (tab: HomeTab) => void }) {
  const { t } = useTranslation();
  return (
    <View style={styles.wrapper}>
      <SlidingTabs
        active={active}
        onChange={onChange}
        /*
         * A cápsula fica AZUL em "Em breve" — é o que o web faz
         * (`HomeTabs.tsx`, TASK-063: "diferenciar visualmente 'Em
         * breve'"). Como o rótulo é genérico, isso vale pras duas telas
         * que usam este componente (Séries e Filmes) de uma vez, sem
         * prop nova em nenhuma delas.
         */
        tone={active === "em-breve" ? "blue" : "amber"}
        options={[
          { value: "minha-lista", label: t("seriesHome.tab.myList") },
          { value: "em-breve", label: t("seriesHome.tab.upcoming") },
        ]}
      />
      {/* NATAL 2026 — pisca-pisca no topo da trilha (só na temporada). `inset` = padding lateral do wrapper (16) + 14. */}
      <ChristmasLights inset={spacing.md + 14} />
    </View>
  );
}

const styles = StyleSheet.create({
  // CORREÇÃO (2026-09-03, decisão do usuário: padronizar borda de tela
  // em 16px app-wide) — `paddingHorizontal` era `spacing.lg` (24). Como
  // o comentário acima explica, `movies.tsx`/`series/index.tsx` só dão
  // `paddingTop` e contam com este componente pro padding horizontal —
  // este `paddingHorizontal` É a borda de tela das duas telas.
  wrapper: {
    paddingHorizontal: spacing.md,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
  },
});
