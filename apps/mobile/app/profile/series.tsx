import { useEffect, useMemo, useState } from "react";
import { View, StyleSheet, SectionList, Pressable } from "react-native";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useLibraryItems } from "@/lib/useLibraryItems";
import { SERIES_CATEGORIES } from "@/lib/seriesCategories";
import { Screen, ScreenHeader, GlassTargetProvider, AmbientGlow, Text, Glass } from "@/components/ui";
import { EmptyShelf } from "@/components/media/EmptyShelf";
import { PageError } from "@/components/media/PageError";
import { PosterGridItem, usePosterCardWidth, POSTER_GRID_GAP } from "@/components/media/PosterGrid";
import { SectionTitle } from "@/components/media/SectionTitle";
import { LibraryGridSkeleton } from "@/components/media/LibraryGridSkeleton";
import { colors, radius, spacing, fontSize, elevation } from "@/lib/theme";
import { SUBPAGE_GLOW_BLOBS } from "@/lib/glowBlobs";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { useTabBarClearance } from "@/lib/useTabBarClearance";
import { useDockVisibility } from "@/lib/useDockVisibility";

function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

/**
 * TASK-116 (correção — Perfil) — porta de `ProfileSeriesPageView.tsx`
 * + `ProfileSeriesSection.tsx`: 5 categorias com cor própria. Diferente
 * da aba Séries (bottom nav), que só mostra "Continue assistindo" +
 * atalhos — esta tela mostra TUDO, categorizado, de uma vez.
 *
 * CORREÇÃO (bug real, reportado — "desço um pouco e trava", mesma
 * causa de `movies.tsx`/`favorite-series.tsx`/`favorite-movies.tsx`)
 * — trocado `ScrollView`+`.map()` por `SectionList` virtualizada (o
 * equivalente do `FlatList` usado nos outros 3, mas com cabeçalho de
 * categoria — `FlatList` sozinha não suporta seção). `SectionList` não
 * tem suporte nativo a colunas, então cada "linha" da lista já vem
 * pré-agrupada em até 3 pôsteres (`chunk`), desenhada lado a lado — a
 * virtualização continua funcionando normalmente, só a UNIDADE que ela
 * desenha por vez é "uma fileira de 3", não "um pôster".
 *
 * NOVO (a pedido, mockup aprovado — https://claude.ai/artifact/Na9mc2ikH748MTvsZLhR96)
 * — saiu o seletor grade/lista (`ViewModeToggle`/`useViewModePreference`):
 * a tela agora é só grade. No lugar dele entrou um botão de FILTRO por
 * categoria (as mesmas 5 de `SERIES_CATEGORIES`) — uma categoria por vez;
 * escolher outra troca a seleção, e "Todas as categorias" limpa o filtro.
 */
export default function ProfileSeriesScreen() {
  /*
   * A BARRA DE NAVEGAÇÃO AGORA APARECE NESTA TELA TAMBÉM (2026-09-09,
   * decisão do usuário) — ela subiu pro layout raiz (`app/_layout.tsx`),
   * como no web. Sendo `position: absolute`, ela não reserva espaço
   * sozinha: sem esta folga no fim do conteúdo, o último item ficaria
   * atrás dela. Mesma conta que as telas de aba já usavam.
   */
  const espacoDoDock = useTabBarClearance();
  const router = useRouter();
  const { t } = useTranslation();
  const { items, isLoading, isError, refetch } = useLibraryItems();
  // NOVO (a pedido, 2026-10-16 — "em todas as telas adiciona a barra de
  // navegações o esconder ao rolar") — ver `lib/useDockVisibility.tsx`.
  const { reportDockScroll } = useDockVisibility();
  const cardWidth = usePosterCardWidth();

  const series = useMemo(() => (items ?? []).filter((item) => item.mediaType === "series"), [items]);
  const nonEmptyCategories = useMemo(
    () =>
      SERIES_CATEGORIES.map((category) => ({
        ...category,
        // CORREÇÃO (bug real, reportado — "ordem diferente do web") —
        // faltava ordenar por atividade mais recente primeiro, igual
        // ao web (`ProfileSeriesSection.tsx`) — antes ficava na
        // ordem crua que `useLibraryItems` devolvia, sem
        // significado nenhum pra quem usa.
        items: series.filter(category.filter).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)),
      })).filter((c) => c.items.length > 0),
    [series]
  );

  // NOVO (filtro por categoria) — uma categoria por vez; `null` = "Todas".
  const [selectedCategorySlug, setSelectedCategorySlug] = useState<string | null>(null);
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [filterRowHeight, setFilterRowHeight] = useState(0);

  // Se a categoria filtrada deixar de ter itens (ex.: usuário moveu o
  // último título dela pra outra categoria enquanto filtrava), limpa o
  // filtro sozinho em vez de mostrar uma tela vazia sem explicação.
  useEffect(() => {
    if (selectedCategorySlug && !nonEmptyCategories.some((c) => c.slug === selectedCategorySlug)) {
      setSelectedCategorySlug(null);
    }
  }, [selectedCategorySlug, nonEmptyCategories]);

  const selectedCategory = selectedCategorySlug
    ? nonEmptyCategories.find((c) => c.slug === selectedCategorySlug)
    : undefined;
  const visibleCategories = selectedCategorySlug
    ? nonEmptyCategories.filter((c) => c.slug === selectedCategorySlug)
    : nonEmptyCategories;

  const sections = useMemo(
    () =>
      visibleCategories.map((category, index) => ({
        slug: category.slug,
        title: t(category.labelKey),
        barColor: category.barColor,
        // BUG REAL, CAUSA RAIZ ENCONTRADA (a pedido — "espaço entre
        // categoria e cards está grande") — `SectionSeparatorComponent`
        // do `SectionList` desenha em volta das DUAS pontas de cada
        // seção (documentação do React Native: "rendered at the top
        // AND bottom of each section"), não só "entre categorias" como
        // parecia: o respiro de `spacing.lg` (24) que devia ficar só
        // ENTRE categorias também aparecia logo depois da pílula,
        // somado ao `marginBottom` do próprio título — dobrando o
        // espaço ali. Removido o `SectionSeparatorComponent`; o respiro
        // entre categorias agora é um `marginTop` no PRÓPRIO título,
        // pulado na primeira (`isFirst`), então só existe exatamente
        // onde deveria.
        isFirst: index === 0,
        // Cada "linha" da lista virtualizada já vem pronta como um
        // array de até 3 pôsteres, desenhados lado a lado.
        data: chunk(category.items, 3),
      })),
    [visibleCategories, t]
  );

  function handlePress(item: { mediaType: "movie" | "series"; id: number }) {
    router.push(item.mediaType === "movie" ? `/movies/${item.id}` : `/series/${item.id}`);
  }

  return (
    <Screen padded={false}>
      {/*
        * CORREÇÃO (bug real, reportado — "nenhuma dessas telas tem as
        * manchas azuis de fundo") — mesma correção de `favorite-series.tsx`
        * (ver comentário lá): `SUBPAGE_GLOW_BLOBS`, já usada em
        * `comments.tsx`/`edit-profile.tsx`.
        */}
      <GlassTargetProvider style={styles.glassFill} background={<AmbientGlow blobs={SUBPAGE_GLOW_BLOBS} />}>
      {/* CORREÇÃO (bug real, reportado — "emenda/linha no topo") — cabeçalho movido pra DENTRO do provider (mesmo padrão de `premium/index.tsx`/`lists/index.tsx`): o brilho de fundo passa por baixo dele, sem emenda/linha. */}
      <ScreenHeader title={t("nav.series")} />
      {/*
        * NOVO (filtro por categoria) — mesmo lugar onde ficava o
        * `ViewModeToggle` (fim da linha); `onLayout` mede a altura pra
        * posicionar o painel exatamente abaixo, mesmo padrão de
        * `top` já usado em `SearchHistoryPanel`/`explore.tsx`.
        */}
      <View style={styles.toggleRow} onLayout={(e) => setFilterRowHeight(e.nativeEvent.layout.height)}>
        <Pressable
          onPress={() => setIsFilterOpen((v) => !v)}
          style={[styles.filterButton, selectedCategory && { backgroundColor: `${selectedCategory.barColor}2e`, borderColor: `${selectedCategory.barColor}73` }]}
          accessibilityRole="button"
          accessibilityLabel={t("profile.filterByCategory")}
        >
          {selectedCategory ? (
            <>
              <View style={[styles.filterDot, { backgroundColor: selectedCategory.barColor }]} />
              <Text style={styles.filterLabelActive}>{t(selectedCategory.labelKey)}</Text>
              <Pressable
                hitSlop={10}
                onPress={(e) => {
                  e.stopPropagation();
                  setSelectedCategorySlug(null);
                  setIsFilterOpen(false);
                }}
              >
                <Feather name="x" size={14} color={colors.muted} />
              </Pressable>
            </>
          ) : (
            <>
              <Feather name="filter" size={14} color={colors.muted} />
              <Text style={styles.filterLabel}>{t("profile.filter")}</Text>
            </>
          )}
        </Pressable>
      </View>

      {isFilterOpen && (
        <>
          <Pressable style={[styles.filterScrim, { top: filterRowHeight }]} onPress={() => setIsFilterOpen(false)} />
          <View style={[styles.filterPanelShadow, { top: filterRowHeight }]}>
            <Glass style={styles.filterPanel}>
              <View style={styles.filterPanelHeader}>
                <Text variant="muted" style={styles.filterPanelLabel}>
                  {t("profile.filterByCategory").toUpperCase()}
                </Text>
              </View>
              <Pressable
                style={styles.filterRow}
                onPress={() => {
                  setSelectedCategorySlug(null);
                  setIsFilterOpen(false);
                }}
              >
                <Text style={styles.filterRowLabel}>{t("profile.allCategories")}</Text>
                {!selectedCategorySlug && <Feather name="check" size={16} color={colors.primary} />}
              </Pressable>
              {nonEmptyCategories.map((category) => (
                <Pressable
                  key={category.slug}
                  style={styles.filterRow}
                  onPress={() => {
                    setSelectedCategorySlug(category.slug);
                    setIsFilterOpen(false);
                  }}
                >
                  <View style={styles.filterRowMain}>
                    <View style={[styles.filterDot, { backgroundColor: category.barColor }]} />
                    <Text style={styles.filterRowLabel}>{t(category.labelKey)}</Text>
                  </View>
                  {selectedCategorySlug === category.slug && <Feather name="check" size={16} color={colors.primary} />}
                </Pressable>
              ))}
            </Glass>
          </View>
        </>
      )}

      {isLoading ? (
        <View style={styles.content}>
          <LibraryGridSkeleton />
        </View>
      ) : isError ? (
        // CORREÇÃO (auditoria de consistência, 2026-09-25 — "erro de
        // rede escondido atrás de um vazio falso") — mesmo padrão de
        // `favorite-movies.tsx`/`movies.tsx`: sem este ramo, uma
        // falha de busca mostrava "sem séries" em vez de erro de
        // verdade com "tentar de novo".
        <View style={styles.content}>
          <PageError message={t("error.loadLibraryFailed")} onRetry={() => refetch()} />
        </View>
      ) : nonEmptyCategories.length === 0 ? (
        <View style={styles.content}>
          <EmptyShelf message={t("profile.emptyLibrarySeries")} actionLabel={t("nav.explore")} actionHref="/(tabs)/explore" />
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(row, index) => row.map((i) => i.id).join("-") + index}
          onScroll={reportDockScroll}
          scrollEventThrottle={16}
          contentContainerStyle={[styles.content, { paddingBottom: espacoDoDock }]}
          stickySectionHeadersEnabled={false}
          renderSectionHeader={({ section }) => (
            <View style={[styles.categoryTitleRow, !section.isFirst && styles.categoryTitleRowSpaced]}>
              <SectionTitle>{section.title}</SectionTitle>
            </View>
          )}
          renderItem={({ item: row, section }) => (
            <View style={styles.gridRow}>
              {row.map((posterItem) => (
                <PosterGridItem
                  key={`${posterItem.mediaType}-${posterItem.id}`}
                  item={posterItem}
                  onPress={handlePress}
                  barColor={section.barColor}
                  cardWidth={cardWidth}
                />
              ))}
            </View>
          )}
        />
      )}
      </GlassTargetProvider>
    </Screen>
  );
}

const styles = StyleSheet.create({
  glassFill: {
    flex: 1,
  },
  content: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
  },
  toggleRow: {
    alignItems: "flex-end",
    paddingHorizontal: spacing.md,
    marginBottom: spacing.md,
  },
  // NOVO (filtro por categoria) — mesma receita "light" do Glass usada
  // no botão que ficava aqui (ViewModeToggle), ver comentário grande em
  // `ViewModeToggle.tsx`.
  filterButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs + 2,
    backgroundColor: "rgba(80,115,180,0.06)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.1)",
    borderRadius: radius.md,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: spacing.xs + 4,
  },
  filterDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  filterLabel: {
    fontSize: fontSize.xs + 1,
    fontWeight: "600",
    color: colors.muted,
  },
  filterLabelActive: {
    fontSize: fontSize.xs + 1,
    fontWeight: "700",
    color: colors.text,
  },
  filterScrim: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(7,9,13,0.55)",
    zIndex: 20,
  },
  filterPanelShadow: {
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
  filterPanel: {
    backgroundColor: "rgba(20,22,30,0.92)",
    borderRadius: radius.md,
    overflow: "hidden",
  },
  filterPanelHeader: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
  },
  filterPanelLabel: {
    fontSize: fontSize.xxs,
    letterSpacing: 0.5,
  },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 1,
  },
  filterRowMain: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm + 2,
  },
  filterRowLabel: {
    fontSize: fontSize.sm,
    color: colors.text,
  },
  /**
   * BUG REAL, CAUSA RAIZ ENCONTRADA (2026-09-17, print real comparado
   * com o web) — o título de cada categoria ("Assistindo"/"Assistir
   * depois"/etc.) era um `<Text variant="subtitle">` cru: título
   * grande, à esquerda, sem nada em volta. No web
   * (`ProfileSeriesSection.tsx`), o mesmo lugar usa o `SectionTitle`
   * compartilhado — a cápsula de vidro pequena, maiúscula, CENTRALIZADA
   * (`mb-2 flex justify-center`) — mesmo componente que "Continue
   * assistindo" na Home já usa certo no mobile
   * (`components/media/SectionTitle.tsx`, já é a réplica exata do
   * web). Bastava reaproveitar, não existia motivo pra essa tela ter
   * ficado com o título cru. `marginBottom: spacing.sm` = `mb-2` (8) do
   * web, igual ao que já estava.
   */
  categoryTitleRow: {
    flexDirection: "row",
    justifyContent: "center",
    marginBottom: spacing.sm,
  },
  // NOVO (causa raiz do espaço dobrado — ver comentário grande junto a
  // `isFirst`, acima) — respiro ENTRE categorias, só a partir da 2ª
  // (pulado na primeira, que já começa logo abaixo da linha do botão
  // de filtro, sem precisar de respiro extra).
  categoryTitleRowSpaced: {
    marginTop: spacing.lg,
  },
  gridRow: {
    flexDirection: "row",
    gap: POSTER_GRID_GAP,
    marginBottom: POSTER_GRID_GAP,
  },
});
