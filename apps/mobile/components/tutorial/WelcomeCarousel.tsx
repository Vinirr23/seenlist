import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text, GelSurface } from "@/components/ui";
import { colors, fontSize, radius, spacing } from "@/lib/theme";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import {
  CategoriesScene,
  ListsScene,
  MarkScene,
  PendingScene,
  RecommendScene,
  SearchScene,
} from "./TutorialScenes";

/**
 * CARROSSEL DE BOAS-VINDAS (2026-12-08, mockup A aprovado) — 6 telas animadas, mostradas uma
 * única vez no primeiro acesso (ver `lib/firstRunTutorial.ts`). Avança sozinho (a 1ª tela
 * dura mais porque tem mais passos) e também por deslize/botão; "Pular" e "Começar" chamam
 * `onFinish`, que grava a marca e fecha a rota.
 */
// `ms` = tempo até avançar sozinho. Tem de ser um pouco MENOR que o loop da cena (`useLoop` em
// `TutorialScenes.tsx`: 1ª cena 9500 ms, demais 5600 ms) — se for maior, a cena recomeça e repete
// o início na frente da pessoa antes de trocar de tela (bug reportado em 2026-12-09: a 1ª tela tinha
// 10500 ms contra um loop de 9500 ms). A folga de 200 ms cobre a animação de rolagem entre telas.
const SLIDES = [
  { key: "search", Scene: SearchScene, title: "tutorial.s1Title", body: "tutorial.s1Body", ms: 9300 },
  { key: "mark", Scene: MarkScene, title: "tutorial.s2Title", body: "tutorial.s2Body", ms: 5400 },
  { key: "categories", Scene: CategoriesScene, title: "tutorial.s3Title", body: "tutorial.s3Body", ms: 5400 },
  { key: "pending", Scene: PendingScene, title: "tutorial.s4Title", body: "tutorial.s4Body", ms: 5400 },
  { key: "lists", Scene: ListsScene, title: "tutorial.s5Title", body: "tutorial.s5Body", ms: 5400 },
  { key: "recommend", Scene: RecommendScene, title: "tutorial.s6Title", body: "tutorial.s6Body", ms: 5400 },
] as const;

export function WelcomeCarousel({ onFinish }: { onFinish: () => void }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const listRef = useRef<FlatList>(null);
  const [page, setPage] = useState(0);
  const last = page === SLIDES.length - 1;

  const goTo = useCallback(
    (index: number) => {
      listRef.current?.scrollToOffset({ offset: index * width, animated: true });
      setPage(index);
    },
    [width]
  );

  // Avança sozinho até a última tela; a cada mudança de página o relógio recomeça.
  useEffect(() => {
    if (last) return;
    const timer = setTimeout(() => goTo(page + 1), (SLIDES[page]?.ms ?? 5600));
    return () => clearTimeout(timer);
  }, [page, last, goTo]);

  const onScrollEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const index = Math.round(event.nativeEvent.contentOffset.x / width);
      setPage(Math.max(0, Math.min(SLIDES.length - 1, index)));
    },
    [width]
  );

  return (
    <View style={styles.root}>
      <Pressable style={[styles.skip, { top: insets.top + 12 }]} onPress={onFinish} hitSlop={12} accessibilityRole="button">
        <Text style={styles.skipText}>{t("tutorial.skip")}</Text>
      </Pressable>

      <FlatList
        ref={listRef}
        data={SLIDES}
        keyExtractor={(item) => item.key}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={onScrollEnd}
        getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
        renderItem={({ item, index }) => (
          <View style={{ width, paddingTop: insets.top + 56 }}>
            <item.Scene active={index === page} />
            <Text style={styles.title}>{t(item.title)}</Text>
            <Text style={styles.body}>{t(item.body)}</Text>
          </View>
        )}
      />

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, spacing.md) + spacing.lg }]}>
        <View style={styles.dots}>
          {SLIDES.map((slide, index) => (
            <View key={slide.key} style={[styles.dot, index === page && styles.dotActive]} />
          ))}
        </View>
        <Pressable onPress={last ? onFinish : () => goTo(page + 1)} accessibilityRole="button">
          <GelSurface style={styles.cta} webCalibrated>
            <Text style={styles.ctaText}>{last ? t("tutorial.start") : t("tutorial.next")}</Text>
          </GelSurface>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  skip: { position: "absolute", right: 20, zIndex: 10 },
  skipText: { fontSize: fontSize.sm, fontWeight: "600", color: colors.muted },
  title: { marginTop: spacing.lg - 2, marginHorizontal: spacing.lg, textAlign: "center", fontSize: fontSize.lgPlus, fontWeight: "700", color: colors.text },
  body: { marginTop: 6, alignSelf: "center", maxWidth: 280, textAlign: "center", fontSize: fontSize.sm, lineHeight: fontSize.sm * 1.625, color: colors.muted },
  footer: { position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center", gap: 22 },
  dots: { flexDirection: "row", gap: 7 },
  dot: { width: 7, height: 7, borderRadius: radius.full, backgroundColor: "rgba(255,255,255,0.2)" },
  dotActive: { width: 22, backgroundColor: colors.primary },
  cta: { minWidth: 200, alignItems: "center", justifyContent: "center", paddingHorizontal: 29, paddingVertical: 13, borderRadius: radius.full },
  ctaText: { fontSize: fontSize.smPlus, fontWeight: "700", color: colors.background },
});

