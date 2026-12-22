import { View, StyleSheet } from "react-native";
import { SlidingTabs } from "@/components/ui";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { spacing } from "@/lib/theme";

// PORTE DO WEB (2026-09-02, reformulação completa da Explorar) —
// versão RN de `apps/web/components/explore/ExploreTabs.tsx`: a
// antiga aba única "Descobrir" (misturava séries e filmes) virou 3
// abas dedicadas, mesma mudança já feita no web em 2026-08-21.
export type ExploreTab = "movies" | "series";

/**
 * REMOVIDO (a pedido, 2026-09-29 — "tirar feed de explorar e colocar na
 * barra de navegação msm") — "feed" tinha entrado como 1ª sub-aba em
 * 2026-09-28; virou aba própria no dock principal um dia depois (ver
 * `components/layout/DockNavegacao.tsx`), então saiu daqui pra não
 * duplicar o mesmo destino em dois lugares da navegação.
 *
 * REMOVIDO (a pedido, 2026-10-01 — Activity Cards no Feed) — "activity"
 * saiu também: a mesma informação (terminou série/filme, avaliou,
 * adicionou à watchlist) passou a aparecer direto no Feed, como cards
 * ricos (`components/feed/ActivityCard.tsx`) — manter a sub-aba aqui
 * também duplicaria o mesmo conteúdo em dois lugares, decisão
 * explícita de remover em vez de manter os dois.
 */
const TABS: { key: ExploreTab; labelKey: string }[] = [
  { key: "movies", labelKey: "explore.tab.movies" },
  { key: "series", labelKey: "explore.tab.series" },
];

/**
 * A PEDIDO (2026-12-22, "a mesma mudança que fizemos na home no
 * trilho das sub-abas... implementar também na sub-aba de explorar",
 * mockup aprovado) — trocado o par de pílulas PRÓPRIAS (gel âmbar na
 * ativa / vidro neutro na inativa, cada uma sua própria superfície)
 * pela MESMA trilha flat (`SlidingTabs`, `appearance="pill"`) já usada
 * em `HomeTabs.tsx`: as duas metades dentro do MESMO painel, iguais
 * (`flex:1`), ativa = painel translúcido com reflexo no topo, sem
 * cor por aba. Histórico do design anterior (gel/vidro, calibração
 * `webCalibrated`) não se aplica mais — ver `git log` se precisar
 * recuperar o motivo de cada detalhe daquela versão.
 */
export function ExploreTabs({ active, onChange }: { active: ExploreTab; onChange: (tab: ExploreTab) => void }) {
  const { t } = useTranslation();

  return (
    <View style={styles.wrapper}>
      <SlidingTabs
        active={active}
        onChange={onChange}
        appearance="pill"
        options={TABS.map((tab) => ({ value: tab.key, label: t(tab.labelKey) }))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Esta fileira é renderizada "crua" (sem container com padding) no
  // Explorar — este `paddingHorizontal` É a borda de tela, igual ao
  // componente anterior já fazia (`row.paddingHorizontal`).
  wrapper: {
    paddingHorizontal: spacing.md,
  },
});
