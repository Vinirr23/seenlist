import { useRef } from "react";
import { View, Image, Pressable, StyleSheet, type ImageSourcePropType } from "react-native";
import { useRouter, type Href } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { Text, GelSurface } from "@/components/ui";
import { EmptyLibrarySceneFx } from "@/components/media/EmptyLibrarySceneFx";
import { SpotlightHint } from "@/components/tutorial/SpotlightHint";
import { colors, fontSize, radius, spacing } from "@/lib/theme";

const EMPTY_LIBRARY_SCENE = require("../../assets/images/empty-library-scene.webp") as ImageSourcePropType;

/**
 * PORTE DO WEB (2026-09-10, achado numa auditoria — Séries/Filmes com
 * "Assistir depois" vazio) — no web (`EmptyLibraryHero.tsx`) o estado
 * vazio de verdade (não o card de erro/carregando) é ilustração +
 * título + subtítulo + botão + divisor "OU", soltos DIRETAMENTE em
 * cima do fundo da Home (sem card, sem borda, sem vidro em volta —
 * ver o histórico enorme de comentários no arquivo do web sobre por
 * que não pode parecer uma caixa). Aqui usava o `EmptyShelf` (card com
 * borda tracejada) igual a qualquer outro estado vazio do app — sem
 * ilustração nenhuma. Este componente é a porta fiel do `EmptyLibraryHero`
 * do web; `EmptyShelf` continua existindo pros outros usos (esses,
 * sim, são cards de verdade no web também).
 *
 * A imagem (luminária + gato dormindo + pipoca + planta) é o MESMO
 * conteúdo do PNG original do web, copiado sem reprocessar — real
 * canal alfa, sem retângulo de fundo (ver comentário completo no
 * arquivo do web sobre a conferência pixel a pixel que confirmou isso
 * antes de usar).
 *
 * OTIMIZAÇÃO (2026-09-22, a pedido — Play Console apontou "Resources"
 * do APK crescendo, e recomendou "otimização de imagens de bitmap")
 * — convertido de `.png` (1,8 MB) pra `.webp` SEM PERDA (`lossless`,
 * não `quality`), verificado programaticamente contra o PNG original
 * pixel a pixel: nos pixels VISÍVEIS (alpha > 0) a diferença é ZERO em
 * todos os canais — só os pixels totalmente transparentes têm RGB
 * "bagunçado" diferente do original, o que não importa (invisível por
 * definição, alpha=0). Ou seja, mantém a mesma conferência pixel a
 * pixel contra o web já validada acima, só que com metade do peso
 * (874 KB). O `.png` antigo (`empty-library-scene.png`) ficou órfão em
 * `assets/images/` — sem nenhum `require()` apontando pra ele agora,
 * não entra mais no bundle, mas continua no repositório até alguém
 * apagar o arquivo.
 */
export function EmptyLibraryHero({
  title,
  subtitle,
  actionLabel,
  actionHref,
  dividerLabel,
  spotlight,
}: {
  title: string;
  subtitle?: string;
  actionLabel: string;
  actionHref: Href;
  dividerLabel?: string;
  /**
   * TUTORIAL DE PRIMEIRO ACESSO (2026-12-08, mockup aprovado) — quando `active`, escurece a tela
   * e deixa só o botão de ação aceso (ver `SpotlightHint`). `onDone` roda quando a pessoa toca
   * (no botão ou fora) — quem chama grava a marca pra nunca mais mostrar. Só passar no estado
   * vazio "de verdade", nunca no "tudo em dia".
   */
  spotlight?: { active: boolean; onDone: () => void };
}) {
  const router = useRouter();
  const buttonRef = useRef<View>(null);

  return (
    <View style={styles.wrapper}>
      {/** `-mb-3 aspect-[3/2] w-full max-w-[437px]` — a ilustração "morde" o espaço de baixo. */}
      <View style={styles.illustrationBox}>
        <Image source={EMPTY_LIBRARY_SCENE} style={styles.illustration} resizeMode="contain" />
        {/** 2026-12-08 — luz, poeira, brilhos e zzz animados por cima da imagem (ver `EmptyLibrarySceneFx.tsx`). */}
        <EmptyLibrarySceneFx />
      </View>

      <Text style={styles.title}>{title}</Text>
      {!!subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}

      {/** Mesmo "gel" âmbar calibrado do botão de `EmptyShelf`, só que com as medidas próprias deste botão (`px-[29px] py-[13px] text-[15px]`, ícone 18). */}
      <View style={styles.actionWrap}>
      <Pressable
        ref={buttonRef}
        collapsable={false}
        onPress={() => {
          spotlight?.onDone();
          router.push(actionHref);
        }}
      >
        <GelSurface style={styles.action} webCalibrated>
          <Feather name="plus" size={18} color={colors.background} />
          <Text style={styles.actionText}>{actionLabel}</Text>
        </GelSurface>
      </Pressable>
      </View>
      {spotlight ? (
        <SpotlightHint
          active={spotlight.active}
          targetRef={buttonRef}
          borderRadius={radius.full}
          onPressTarget={() => {
            spotlight.onDone();
            router.push(actionHref);
          }}
          onDismiss={spotlight.onDone}
        />
      ) : null}

      {!!dividerLabel && (
        <View style={styles.dividerRow}>
          <View style={styles.dividerLine} />
          <Text style={styles.dividerLabel}>{dividerLabel}</Text>
          <View style={styles.dividerLine} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  /** `flex flex-col items-center px-2 pt-0 text-center`. */
  wrapper: {
    alignItems: "center",
    paddingHorizontal: spacing.xs,
  },
  illustrationBox: {
    width: "100%",
    maxWidth: 437,
    aspectRatio: 3 / 2,
    marginBottom: -12,
  },
  illustration: {
    width: "100%",
    height: "100%",
  },
  /** `text-xl font-bold text-text` = 20px. */
  // FASE 2 (consistência visual sistêmica, 2026-09-26) — token formalizado `fontSize.lgPlus` (era literal 20, mesmo valor).
  title: {
    fontSize: fontSize.lgPlus,
    fontWeight: "700",
    color: colors.text,
    textAlign: "center",
  },
  /** `mt-2 max-w-[280px] text-sm leading-relaxed text-muted`. */
  subtitle: {
    marginTop: spacing.xs,
    maxWidth: 280,
    fontSize: fontSize.sm,
    lineHeight: fontSize.sm * 1.625,
    color: colors.muted,
    textAlign: "center",
  },
  /**
   * `mt-5 ... gap-1.5 rounded-full px-[29px] py-[13px]`.
   *
   * CORREÇÃO (2026-09-10, reportado — "botão 'Explorar séries' está
   * quadrado") — o comentário acima sempre disse `rounded-full`, mas
   * o `borderRadius` nunca foi escrito de verdade nesta folha de
   * estilo — ficou reto desde a criação do componente.
   */
  action: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 29,
    paddingVertical: 13,
    borderRadius: radius.full,
  },
  /** A margem de cima fica FORA do Pressable medido pelo foco do tutorial (senão o anel incluía os 20 de margem). */
  actionWrap: {
    marginTop: spacing.lg - 4, // 20, igual a antes
  },
  /** `text-[15px] font-bold text-background`. */
  // FASE 2 (consistência visual sistêmica, 2026-09-26, decisão do usuário) — token formalizado `fontSize.smPlus` (mesmo valor).
  actionText: {
    fontSize: fontSize.smPlus,
    fontWeight: "700",
    color: colors.background,
  },
  /** `mt-6 flex w-full items-center gap-3 text-[11px] ... uppercase tracking-wide text-muted/70`. */
  dividerRow: {
    marginTop: spacing.lg,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    width: "100%",
  },
  dividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(255,255,255,0.1)",
  },
  dividerLabel: {
    fontSize: fontSize.xxs,
    fontWeight: "600",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: "rgba(140,147,168,0.7)",
  },
});
