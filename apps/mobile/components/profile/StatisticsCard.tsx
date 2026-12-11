// `ScrollView` saiu daqui: era resto do carrossel revertido em
// 2026-09-03 (ver "REVERTIDO" na doc do componente), já não tinha uso.
import { memo } from "react";
import { View, Image, Pressable, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useProfileStats } from "@/lib/useProfileStats";
import { formatWatchDuration } from "@/lib/profileStats";
import { Text, Skeleton, Glass, CountingNumber } from "@/components/ui";
import { PageError } from "../media/PageError";
import { ChristmasLights } from "@/components/christmas/ChristmasLights";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { INTL_LOCALES } from "@/lib/i18n/translations";
import { colors, radius, spacing, fontSize } from "@/lib/theme";

/**
 * Mesma imagem de brilho já desfocada usada pelo `AmbientGlow`
 * (`components/ui/Glass.tsx`) e pelo brilho da aba ativa da barra
 * (`app/(tabs)/_layout.tsx`) — ver o histórico completo no `Glass.tsx`:
 * um `LinearGradient` NÃO reproduz `radial-gradient` (não tem queda
 * radial, a mancha vira faixa/círculo de borda definida), e a solução
 * validada no aparelho foi o PNG que já nasce borrado, colorido por
 * `tintColor`.
 */
const GLOW_IMAGE = require("../../assets/images/glow-soft.png");

/**
 * CORREÇÃO (2026-09-04, print real mobile × web lado a lado — "está um
 * pouco diferente") — o card saía CINZA LAVADO, e por tabela a legenda
 * de cada métrica sumia (mesmo `colors.muted` do web, #8C93A8: o
 * problema nunca foi a cor do texto, foi o fundo atrás dele ficar
 * claro demais e comer o contraste).
 *
 * Causa raiz: o web pinta DUAS manchas RADIAIS pequenas, de canto —
 * `radial-gradient(55% 65% at 14% 10%, rgba(255,255,255,0.17),
 * transparent 55%)` e `radial-gradient(50% 55% at 92% 100%,
 * rgba(42,127,184,0.18), transparent 60%)`. Eu tinha portado as duas
 * como `LinearGradient` do canto superior esquerdo até (0.7, 0.65):
 * um véu branco cobrindo ~2/3 do card, onde o web tem um brilho de
 * canto que já morre aos 55%. Somando com o `gradientNeutral` que o
 * próprio `Glass` desenha, o miolo do card ficava ~1,7× mais branco
 * que o web.
 *
 * A geometria abaixo é lida direto do CSS: numa `radial-gradient` com
 * tamanho explícito, `55% 65%` são os raios (da largura e da altura da
 * caixa) da elipse final, e `transparent 55%` corta a 55% desse raio —
 * então o brilho VISÍVEL tem raio 0,55 × 55% ≈ 30% da largura e
 * 0,55 × 65% ≈ 36% da altura, centrado em (14%, 10%). A caixa da
 * imagem é o dobro disso, deslocada pra manter o mesmo centro. O
 * `Glass` já tem `overflow: "hidden"`, então o que passa da borda é
 * recortado igual ao CSS faz.
 */
const CARD_GLOWS = [
  {
    key: "white",
    tint: "rgb(255,255,255)",
    opacity: 0.17,
    // centro (14%, 10%), raio visível ~30%×36% → caixa 60%×72%
    left: "-16%",
    top: "-26%",
    width: "60%",
    height: "72%",
  },
  {
    key: "blue",
    tint: "rgb(42,127,184)",
    opacity: 0.18,
    // centro (92%, 100%), raio visível ~30%×33% → caixa 60%×66%
    left: "62%",
    top: "67%",
    width: "60%",
    height: "66%",
  },
] as const;

/**
 * Blocos de vidro (2026-12-11, opção B): a cor da mídia aparece só como
 * brilho suave no canto do bloco — âmbar pra séries, o MESMO azul do "Em
 * breve" (`gelBlue`) pra filmes. Número branco, legenda cinza.
 */
interface Tone {
  glow: string;
}
/**
 * Receita de vidro dos blocos (2026-12-11, opção B): véu branco translúcido +
 * borda de 1px com topo claro e base escura (o "rim" do `Glass`). Sem
 * `BlurView` aninhado — o card de fora já é um `Glass`.
 */
const GLASS_TILE = {
  backgroundColor: "rgba(255,255,255,0.05)",
  borderWidth: 1,
  borderTopColor: "rgba(255,255,255,0.22)",
  borderLeftColor: "rgba(255,255,255,0.12)",
  borderRightColor: "rgba(255,255,255,0.12)",
  borderBottomColor: "rgba(0,0,0,0.25)",
  borderRadius: radius.md + 6,
  overflow: "hidden",
} as const;
const AMBER: Tone = { glow: colors.primary };
const BLUE: Tone = { glow: "rgb(90,165,235)" }; // topo do degradê de `gelBlue`

/**
 * TASK-116 (correção — Perfil) — porta de `StatisticsCard.tsx`.
 * Card com 4 números de prévia — diferente do carrossel de 7
 * (`StatsCarousel`, usado só no perfil PÚBLICO de outra pessoa).
 * "Ver detalhes" leva pra `/profile/stats`, a tela completa com
 * abas Séries/Filmes.
 *
 * Redesign (a pedido, mesmo visual do web) — degradê de verdade via
 * `expo-linear-gradient` (instalado a pedido, precisou de build
 * novo). Ícone por métrica, "Ver detalhes" como pílula preenchida em
 * vez de só a seta. Carregando/erro usam fundo sólido (`cardStatic`)
 * — não faz sentido animar/degradê num estado que nem tem dado pra
 * mostrar ainda.
 *
 * REVERTIDO (2026-09-03, a pedido — "estatísticas, deixa igual web",
 * comparado ao vivo num celular físico) — tinha virado carrossel de
 * rolagem horizontal (pedido anterior, "quero essas estatísticas
 * apareçam como carrossel"), cada item no seu próprio `Glass`
 * (BlurView aninhado) — a 4ª métrica (tempo assistindo filmes) ficava
 * fora da tela, só visível arrastando, e a estrutura toda ficou
 * diferente do card único do web. Voltou a ser uma grade 2×2 (`grid`
 * abaixo) DENTRO do mesmo `Glass` externo do card — igual ao web
 * (`apps/web/components/profile/StatisticsCard.tsx`: `grid grid-cols-2
 * gap-4`, cada item é só ícone + coluna de texto, sem card próprio por
 * item). Toque continua só na pílula "Ver detalhes" — no web também é
 * só o `Link` da pílula, o resto do card não é clicável.
 */
/**
 * MEMOIZADO (2026-09-17, causa raiz do "delay na mudança de abas" —
 * ver `Glass.tsx`/`app/(tabs)/profile.tsx`) — zero props, então
 * `memo()` sem comparador nunca deixa passar um re-render desnecessário:
 * só recalcula quando o PRÓPRIO estado interno (`useProfileStats`)
 * muda, nunca porque um hook IRMÃO em `ProfileScreen` (`useFollowCounts`,
 * `useSeriesActivityIds`, etc.) resolveu e disparou um re-render do pai.
 */
export const StatisticsCard = memo(function StatisticsCard() {
  const router = useRouter();
  const { stats, isLoading, refetch } = useProfileStats();
  const { t, locale } = useTranslation();
  const numberFormatter = new Intl.NumberFormat(INTL_LOCALES[locale]);

  /** Título FORA do card (2026-12-11, a pedido): mesmo formato do "Conquistas" (`AchievementsCard`) — ícone âmbar de 16 + texto 16/700, 8px acima do card. */
  const sectionTitle = (
    <View style={styles.sectionHeader}>
      <Feather name="bar-chart-2" size={16} color={colors.primary} />
      <Text style={styles.sectionTitleText}>{t("profile.statistics")}</Text>
    </View>
  );

  if (isLoading && !stats) {
    return (
      <View>
        {sectionTitle}
        <View style={[styles.card, styles.cardStatic]}>
          <View style={styles.tileRow}>
            <Skeleton width="48%" height={76} style={styles.skeletonBlock} />
            <Skeleton width="48%" height={76} style={styles.skeletonBlock} />
          </View>
        </View>
      </View>
    );
  }
  if (!stats) {
    return (
      <View>
        {sectionTitle}
        <View style={[styles.card, styles.cardStatic]}>
          <PageError message={t("profile.errorLoadStats")} onRetry={() => refetch()} />
        </View>
      </View>
    );
  }

  /**
   * BLOCOS COM RELEVO (2026-12-11, opção 4 do mockup "Jornada + Conquistas"):
   * grade 2×2 — tempo em séries, tempo em filmes, episódios assistidos,
   * filmes concluídos — e, no pé do mesmo card, a faixa de conquistas
   * (`AchievementsStrip`). Séries/episódios em âmbar, filmes em teal. As
   * legendas reaproveitam chaves já traduzidas, sem texto novo.
   */
  const formatDuration = (n: number) => formatWatchDuration(n, t).primary;
  const formatCount = (n: number) => numberFormatter.format(n);
  const rows: { key: string; label: string; value: number; format: (n: number) => string; tone: Tone }[][] = [
    [
      { key: "seriesTime", label: t("profile.stats.timeWatchingSeries"), value: stats.seriesWatchMinutes, format: formatDuration, tone: AMBER },
      { key: "moviesTime", label: t("profile.stats.timeWatchingMovies"), value: stats.movieWatchMinutes, format: formatDuration, tone: BLUE },
    ],
    [
      { key: "episodes", label: t("profile.stats.episodesWatched"), value: stats.episodesWatched, format: formatCount, tone: AMBER },
      { key: "movies", label: t("profile.stats.moviesCompleted"), value: stats.moviesCompleted, format: formatCount, tone: BLUE },
    ],
  ];

  /*
   * Este card foi o corpo de prova da calibração do vidro (2026-09-04,
   * aprovada no aparelho): a cor do véu, medida contra os pixels do
   * web, virou o `base` das receitas em `lib/theme.ts` e vale pra todo
   * `Glass` do app. Nada especial aqui — usa o padrão, como os outros.
   */
  return (
    <View>
      {sectionTitle}
      <Glass style={styles.card}>
      {/* NATAL 2026 — pisca-pisca no topo do card (só na temporada). */}
      <ChristmasLights top={0} />
      {/*
        * CORREÇÃO (a pedido, 2026-09-02 — comparação lado a lado com
        * print real do web, "não está igual") — `StatisticsCard.tsx`
        * do web pinta o card com DOIS `radial-gradient`: um branco no
        * canto superior esquerdo, outro azulado no canto inferior
        * direito, por CIMA do vidro neutro. O `Glass` genérico daqui
        * só tem o gradiente neutro (`glass.gradientNeutral`,
        * `Glass.tsx`, igual em todo card do app) — sem essas duas
        * manchas extras, o card ficava mais uniforme/chapado que o
        * web. Camadas extra aqui, iguais ao mesmo ajuste feito nas
        * pílulas de contagem do Perfil (`profile.tsx`) — ajuste no
        * COMPONENTE, `Glass.tsx` continua intocado.
        */}
      {/* `pointerEvents` é prop de `View`, não de `Image` — daí a View em volta (mesma caixa, geometria inalterada). */}
      <View style={StyleSheet.absoluteFillObject} pointerEvents="none">
        {CARD_GLOWS.map((glow) => (
          <Image
            key={glow.key}
            source={GLOW_IMAGE}
            // `stretch` (e não `cover`): o web usa raios diferentes pra
            // largura e altura, ou seja uma ELIPSE — esticar a imagem na
            // caixa calculada é o que reproduz isso.
            resizeMode="stretch"
            style={{
              position: "absolute",
              left: glow.left,
              top: glow.top,
              width: glow.width,
              height: glow.height,
              tintColor: glow.tint,
              opacity: glow.opacity,
            }}
          />
        ))}
      </View>
      <View style={styles.tiles}>
        {rows.map((row, rowIndex) => (
          <View key={rowIndex} style={styles.tileRow}>
            {row.map((tile) => (
              <Pressable
                key={tile.key}
                style={({ pressed }) => [styles.tile, pressed && styles.tilePressed]}
                onPress={() => router.push("/profile/stats")}
                accessibilityRole="button"
                accessibilityLabel={`${tile.label}, ${tile.format(tile.value)}`}
              >
                <Image
                  source={GLOW_IMAGE}
                  resizeMode="stretch"
                  style={[styles.tileGlow, { tintColor: tile.tone.glow }]}
                />
                <Text
                  style={styles.tileCaption}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                >
                  {tile.label}
                </Text>
                <CountingNumber
                  value={tile.value}
                  formatter={tile.format}
                  style={styles.tileValue}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                />
              </Pressable>
            ))}
          </View>
        ))}
      </View>
      </Glass>
    </View>
  );
});

const styles = StyleSheet.create({
  skeletonLabel: {
    marginTop: 4,
  },
  card: {
    borderRadius: radius.lg,
    padding: spacing.md,
    /*
     * A borda deste card NÃO é definida aqui de propósito. Ela vem do
     * `Glass` com a prop `rim`, que pinta COR POR LADO no mesmo anel de
     * 1px (topo claro, laterais no 0.10 literal do web, base escura) —
     * ver `rimBorder` em `components/ui/Glass.tsx`, com a medição.
     *
     * Uma tentativa anterior fixava `borderColor` uniforme em 0.06 aqui.
     * Removida: como o `style` do componente é a ÚLTIMA camada do array
     * no `Glass`, ela sobrescrevia as cores por lado e apagava
     * justamente a espessura de vidro que se queria.
     */
  },
  cardStatic: {
    backgroundColor: colors.surface,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    marginBottom: spacing.sm,
  },
  sectionTitleText: {
    fontSize: fontSize.md,
    fontWeight: "700",
    color: colors.text,
  },
  /**
   * CORREÇÃO (2026-09-04, print real mobile × web) — a pílula estava
   * visivelmente menor que a do web. Valores do web
   * (`StatisticsCard.tsx`, classes do `Link`): `px-3.5` = 14px,
   * `py-2` = 8px, `gap-1` = 4px. Eu tinha 10 / 4 / 2 — cada um pela
   * metade ou perto disso, o que encolhia o botão inteiro.
   */
  pillButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    borderRadius: radius.full,
    paddingHorizontal: 14,
    /**
     * CORREÇÃO (2026-09-04, medido) — o web usa `py-2` (8) e o mobile
     * também usava, mas a altura final saía menor: normalizando pela
     * largura do card, 7.51% contra 7.78% do web (~1px a menos). A causa
     * é a caixa de linha: o mesmo texto de 11px ocupa menos altura no RN
     * do que no navegador. Meio pixel de cada lado fecha exatamente essa
     * diferença, sem mexer em fonte nem em largura.
     */
    paddingVertical: spacing.sm + 0.5,
  },
  /**
   * CORREÇÃO (2026-09-03, a pedido — "o botão 'ver detalhes' ainda não
   * está igual ao web") — faltava `textTransform: "uppercase"` (web:
   * classe `uppercase`, `StatisticsCard.tsx`) — o texto vinha da
   * tradução em "Ver detalhes" (frase normal) e ficava assim na tela,
   * só o "Editar" (`profile.tsx`, `editButtonText`) já tinha esse
   * ajuste. Ver comentário em `Glass.tsx` (`gelWrap`) pro resto da
   * correção (borda + sombra que faltavam no botão em si).
   */
  // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.xxs` (era literal 11, mesmo valor).
  pillButtonText: {
    fontSize: fontSize.xxs,
    fontWeight: "700",
    color: colors.background,
    textTransform: "uppercase",
    /** `tracking-wide` do web = 0.025em; a 11px dá ~0.275px. Faltava aqui. */
    letterSpacing: 0.275,
  },
  skeletonBlock: {
    borderRadius: 14,
  },
  tiles: {
    gap: spacing.sm + 2,
  },
  tileRow: {
    flexDirection: "row",
    gap: spacing.sm + 2,
  },
  /** Bloco de vidro (receita `GLASS_TILE`), toca → `/profile/stats`. */
  tile: {
    ...GLASS_TILE,
    flex: 1,
    minWidth: 0,
    paddingVertical: spacing.sm + 5,
    paddingHorizontal: spacing.sm + 5,
  },
  tilePressed: {
    opacity: 0.8,
  },
  /** Brilho de canto (imagem já desfocada, tingida pela mídia). */
  tileGlow: {
    position: "absolute",
    right: "-30%",
    top: "-40%",
    width: "75%",
    height: "110%",
    opacity: 0.4,
  },
  tileCaption: {
    fontSize: fontSize.xxs,
    lineHeight: 14,
    fontWeight: "500",
    color: colors.muted,
  },
  /** Valor do bloco. `lineHeight` explícito (sem ele a Plus Jakarta no iOS reserva uma caixa bem mais alta que o texto). */
  tileValue: {
    marginTop: spacing.sm + 2,
    fontSize: 28,
    lineHeight: 32,
    fontWeight: "800",
    color: colors.text,
  },
  /** CORREÇÃO (2026-09-03, comparado com o web) — era 11; o web usa `text-xs` (`StatisticsCard.tsx`, legenda de cada métrica) = 12px. */
  label: {
    fontSize: fontSize.xs,
    lineHeight: 16,
  },
});
