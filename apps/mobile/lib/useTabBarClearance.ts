import { useSafeAreaInsets } from "react-native-safe-area-context";

/**
 * CORREÇÃO (2026-09-04, porte do "Floating Glass Dock" — ver
 * `app/(tabs)/_layout.tsx`) — a barra deixou de ser uma caixa sólida
 * encostada no rodapé (`bottom: 0`, altura fixa 56px) e virou um dock
 * flutuante, com sua PRÓPRIA margem até a borda de baixo da tela
 * (`DOCK_FLOATING_GAP`, 12px, antes de somar a área segura). O espaço
 * total ocupado por baixo do conteúdo agora é maior: a margem
 * flutuante (12px) + a altura de verdade do dock.
 *
 * ATUALIZADO (2026-09-22, dock aumentado ~15% — ver `DOCK_SCALE` em
 * `DockNavegacao.tsx`, mesma sessão, "quero só aumentar um pouco o
 * tamanho da barra") — a conta é a MESMA de sempre (padding vertical
 * de cada lado + caixa do ícone + gap + legenda), só com os números já
 * escalados de lá: 12px de padding × 2 + caixa do ícone 28px + 2px de
 * gap + ~16px da legenda (fonte 12px agora, era 10px) ≈ 70px. Se
 * `DOCK_SCALE` mudar de novo, este número precisa acompanhar — senão
 * volta o bug do último item de lista escondido atrás do dock.
 */
/** Acompanha `DOCK_FLOATING_GAP` de `components/layout/DockNavegacao.tsx` (era 12; barra desceu na tela em 2026-12-11). */
const DOCK_FLOATING_GAP = 4;
const DOCK_HEIGHT = 70;
const EXTRA_GAP = 16;

/**
 * TASK-176 (achado real, a pedido — "precisa de espaço", último item
 * de lista ficando atrás da barra) — o dock de navegação é
 * `position: absolute`, então não reserva espaço no layout normal da
 * tela sozinho. Toda tela com `ScrollView`/`FlatList` precisa somar
 * essa distância no `paddingBottom` do CONTEÚDO, ou o último item fica
 * escondido atrás dele — mesmo cálculo já usado pro botão de criar
 * post (`CreatePostButton.tsx`).
 *
 * A folga vai no conteúdo, NUNCA no contêiner da tela: no web o
 * conteúdo passa POR BAIXO da barra (ela é `fixed`, com `pb-32` no
 * `PageContainer` só pra o último item não sumir) — e é justamente
 * esse conteúdo passando atrás que dá o efeito de vidro. Cortar a área
 * de rolagem antes da barra deixaria ela sempre sobre fundo liso.
 *
 * VALE PRA TODAS AS TELAS agora (2026-09-09, decisão do usuário — "a
 * barra de navegação não está aparecendo em várias telas"): a barra
 * subiu de `app/(tabs)/_layout.tsx` pro layout raiz
 * (`app/_layout.tsx`), como no `(main)/layout.tsx` do web, então
 * também aparece nas telas empilhadas (detalhe de série/filme,
 * episódio, avaliações, configurações, perfil público...). Antes, só
 * as telas de aba precisavam desta folga.
 */
export function useTabBarClearance(): number {
  const insets = useSafeAreaInsets();
  return DOCK_FLOATING_GAP + DOCK_HEIGHT + EXTRA_GAP + insets.bottom;
}
