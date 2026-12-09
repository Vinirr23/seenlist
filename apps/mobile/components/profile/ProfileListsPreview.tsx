import { memo, useCallback, useState } from "react";
import { View, Pressable, ScrollView, StyleSheet } from "react-native";
import { Image } from "expo-image";
import { useRouter, useFocusEffect } from "expo-router";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { fetchMyListsWithPreview, type ListWithPreview } from "@/lib/lists";
import { tmdbImageUrl } from "@/lib/library";
import { Text, Skeleton, Glass } from "@/components/ui";
import { colors, radius, spacing, fontSize } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";

const CARD_SIZE = 112;

/**
 * Porta de `ProfileListsPreview.tsx` do web — "Minhas listas" ganha o
 * efeito "baralho" (pôsteres empilhados/levemente rotacionados) em
 * vez de uma linha só com contador. Mesma regra: índice 0 é o item
 * mais recente (a consulta já vem ordenada assim), fica na frente
 * sem rotação; os de trás alternam o lado, tipo um baralho de
 * verdade.
 *
 * Correção (bug real, reportado) — buscava só na montagem
 * (`useEffect` com deps vazias); como a aba Perfil fica montada em
 * segundo plano (o React Navigation não desmonta abas ao trocar),
 * criar/editar uma lista em outra tela e voltar pro Perfil nunca
 * disparava uma busca nova. Trocado por `useFocusEffect` (mesmo
 * padrão já usado em `ProfileRecommendationsPreview`), que busca de
 * novo toda vez que a aba ganha foco.
 */
/**
 * MEMOIZADO (2026-09-17, causa raiz do "delay na mudança de abas" —
 * ver `Glass.tsx`/`app/(tabs)/profile.tsx`) — zero props; só
 * recalcula pelo próprio estado interno, nunca por um hook irmão de
 * `ProfileScreen` resolvendo e re-renderizando o pai.
 */
export const ProfileListsPreview = memo(function ProfileListsPreview() {
  const router = useRouter();
  const { t, locale } = useTranslation();
  const [lists, setLists] = useState<ListWithPreview[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // O foco do tutorial neste cartão foi REMOVIDO (2026-12-09, pedido do usuário): o cartão fica
  // abaixo da dobra do Perfil, e ao rolar até ele o foco (fixo na tela) sumia — não funcionava.

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      fetchMyListsWithPreview(locale)
        .then((data) => {
          if (!cancelled) setLists(data);
        })
        .catch((error) => {
          console.error("[ProfileListsPreview] Falha ao buscar listas", error);
          if (!cancelled) setLists([]);
        })
        .finally(() => {
          if (!cancelled) setIsLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }, [locale])
  );

  return (
    <View style={styles.section}>
      {/* PADRONIZAÇÃO (2026-09-03, auditoria "implementar tudo que não
        * envolve redesign") — cabeçalho agora é clicável (Pressable +
        * chevron), levando pra `/lists`, igual ao padrão já usado em
        * `ProfileMediaCarousel.tsx` ("Séries"/"Filmes"/favoritos). Antes
        * só os cards individuais navegavam — o título "Minhas listas"
        * em si não era um link, inconsistente com o resto do Perfil. */}
      <Pressable style={styles.sectionHeader} onPress={() => router.push("/lists")}>
        <View style={styles.sectionTitle}>
          {/* Mesmo ícone de `app/lists/index.tsx` — ver o comentário de
            * causa raiz lá ("check-square" do Feather não é o
            * `ListChecks` do lucide que o web usa; trocado por
            * `format-list-checks`). */}
          <MaterialCommunityIcons name="format-list-checks" size={16} color={colors.primary} />
          <Text style={styles.sectionTitleText}>{t("profile.myLists")}</Text>
        </View>
        <Feather name="chevron-right" size={16} color={colors.muted} />
      </Pressable>

      {isLoading ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} width={CARD_SIZE} height={128} />
          ))}
        </ScrollView>
      ) : !lists || lists.length === 0 ? (
        <Pressable onPress={() => router.push("/lists")}>
          <Glass style={styles.emptyCard}>
            <Feather name="plus" size={24} color={colors.muted} />
            <Text style={styles.emptyText}>{t("profile.createFirstList")}</Text>
          </Glass>
        </Pressable>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          {lists.map((list) => (
            <Pressable key={list.id} style={styles.card} onPress={() => router.push(`/lists/${list.id}`)}>
              <View style={styles.deck}>
                {list.previewPosters.length === 0 ? (
                  <View style={styles.deckEmpty}>
                    <MaterialCommunityIcons name="format-list-checks" size={24} color={colors.muted} style={{ opacity: 0.4 }} />
                  </View>
                ) : (
                  list.previewPosters.slice(0, 4).map((posterPath, index, arr) => {
                    const posterUrl = tmdbImageUrl(posterPath, "w185");
                    const zIndex = arr.length - index;
                    const rotation = index === 0 ? 0 : (index % 2 === 0 ? 1 : -1) * index * 4;
                    const translateY = index === 0 ? 0 : index * -3;
                    return (
                      <View
                        key={index}
                        style={[
                          styles.deckPoster,
                          { zIndex, transform: [{ translateY }, { rotate: `${rotation}deg` }] },
                        ]}
                      >
                        {posterUrl && <Image source={{ uri: posterUrl }} style={styles.deckPosterImage} contentFit="cover" />}
                      </View>
                    );
                  })
                )}
                {/*
                  REDESENHADO (2026-10-14 — "ícone+'Compartilhada' em
                  âmbar embaixo do pôster" trocado por um selo redondo
                  DENTRO do baralho, mockup Opção A aprovado:
                  https://claude.ai/artifact/7PT1L7ESRaBQpQGrHo637r).
                  Mesma regra de `isShared` do selo da grade dedicada
                  (`ListCollectionCard.tsx`) — convite pendente já conta
                  como "compartilhada" pra consistência entre as duas
                  telas. Cor azul (`colors.info`, #3A85CE) em vez de
                  âmbar — a pedido, pra não competir com o âmbar de
                  prioridade/destaque usado noutros cards.
                */}
                {(!!list.coOwner || list.isCoOwnedByMe) && (
                  <View style={styles.sharedBadge}>
                    <Feather name="users" size={11} color="#fff" />
                  </View>
                )}
              </View>
              <Text numberOfLines={1} style={styles.listName}>
                {list.name}
              </Text>
              <Text variant="muted" style={styles.listCount}>
                {list.itemCount} {list.itemCount === 1 ? "item" : "itens"}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  // CORREÇÃO (2026-09-03, decisão do usuário: padronizar borda de tela
  // em 16px app-wide) — `paddingHorizontal` era `spacing.lg` (24); web
  // usa `px-4` (`spacing.md`=16) como borda de tela. `marginBottom`
  // (ritmo vertical entre seções) NÃO foi tocado — fora do escopo.
  /**
   * CORREÇÃO (2026-09-04, auditoria mobile × web) — o
   * `paddingHorizontal` saiu daqui: o web usa `-mx-4 … px-4` na trilha
   * de rolagem, ou seja ela SANGRA até a borda da tela e só o conteúdo
   * começa a 16px. Com o padding na seção, a `ScrollView` era
   * recortada e o último card parava 16px antes da borda. O respiro
   * foi pro conteúdo da lista (`row`) e pros elementos que não sangram
   * (cabeçalho e card vazio).
   */
  section: {
    marginBottom: spacing.lg,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
    /** 16 de borda de tela (a `section` não pada mais) + `px-1` (4) do web. */
    paddingHorizontal: spacing.md + spacing.xs,
  },
  /** CORREÇÃO (2026-09-03, comparado com o web) — era `spacing.xs` (4); o web usa `gap-2` (`ProfileListsPreview.tsx`, ícone+título) = 8px. */
  sectionTitle: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  /** fontSize.md (16) / "700" já batem com o web (`text-base font-bold` = 16px/700, `ProfileListsPreview.tsx`) — menor/menos peso que o título dos carrosséis de pôster (`ProfileMediaCarousel.tsx`, 18px/800) de propósito, os dois são diferentes no próprio web. */
  sectionTitleText: {
    fontSize: fontSize.md,
    fontWeight: "700",
    color: colors.text,
  },
  /** CORREÇÃO (2026-09-03, comparado com o web) — era `spacing.sm` (8); o web usa `gap-3` (`ProfileListsPreview.tsx`, fileira de listas) = 12px — sem token exato, valor literal. */
  row: {
    gap: 12,
    /** Equivale ao `px-4` do web na trilha que sangra. */
    paddingHorizontal: spacing.md,
  },
  /** CORREÇÃO (2026-09-03, comparado com o web) — `gap: spacing.xs` (4); o web usa `gap-2` (`ProfileListsPreview.tsx`, card de convite vazio) = 8px. */
  emptyCard: {
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    borderStyle: "dashed",
    /** CORREÇÃO (2026-09-04) — era `radius.md` (10); web usa `rounded-lg` = 8 (aqui, diferente do carrossel de pôster, que usa `rounded-2xl`). Ganhou também o `px-4` do web e a borda de tela. */
    borderRadius: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xl,
    marginHorizontal: spacing.md,
  },
  emptyText: {
    fontSize: fontSize.sm,
    fontWeight: "600",
    color: colors.text,
  },
  card: {
    width: CARD_SIZE,
  },
  deck: {
    width: CARD_SIZE,
    height: CARD_SIZE,
    // NOVO (2026-10-14) — ancora `sharedBadge` (absolute), abaixo.
    position: "relative",
  },
  deckEmpty: {
    height: "100%",
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    /** CORREÇÃO (2026-09-04) — era `radius.md` (10); web `rounded-lg` = 8. ATUALIZADO (FASE 2, 2026-09-26) — token formalizado `radius.poster`, mesmo papel de pôster do resto do app. */
    borderRadius: radius.poster,
    backgroundColor: colors.surface,
  },
  deckPoster: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: "hidden",
    /** CORREÇÃO (2026-09-04) — era `radius.md` (10); web `rounded-lg` = 8. ATUALIZADO (FASE 2, 2026-09-26) — token formalizado `radius.poster`. */
    borderRadius: radius.poster,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  deckPosterImage: {
    width: "100%",
    height: "100%",
  },
  /** CORREÇÃO (2026-09-03, comparado com o web) — `fontSize.sm` (14) era maior que o web: `text-xs font-medium` (`ProfileListsPreview.tsx`, nome da lista) = 12px/500. `marginTop: 6` já batia com `mt-1.5` (6px) — não mudou. */
  listName: {
    marginTop: 6,
    fontSize: fontSize.xs,
    fontWeight: "500",
    color: colors.text,
  },
  // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.xxs` (era literal 11, mesmo valor).
  listCount: {
    fontSize: fontSize.xxs,
  },
  /**
   * REDESENHADO (2026-10-14, mockup Opção A aprovado — ver comentário
   * no JSX acima) — era uma linha de texto abaixo do pôster
   * (`sharedRow`/`sharedText`, em âmbar); virou selo redondo DENTRO do
   * baralho, mesma receita visual de `ListCollectionCard.tsx` (fundo
   * azul chapado + contorno fino, pra garantir contraste em qualquer
   * pôster — nunca mais fundo translúcido).
   */
  sharedBadge: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.info,
    borderWidth: 1.5,
    borderColor: "rgba(5,7,11,0.55)",
    shadowColor: "#000",
    shadowOpacity: 0.45,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
    zIndex: 10,
  },
});
