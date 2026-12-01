// Testes das regras puras de `seriesLifecycle.ts`.
// Rodar: `npx tsx --test supabase/functions/_shared/seriesLifecycle.test.ts`
import test from "node:test";
import assert from "node:assert/strict";
import { decideLifecycleEvent, mergeSnapshot } from "./seriesLifecycle.ts";

const snap = (status: string | null, numberOfSeasons: number | null) => ({ status, numberOfSeasons });

test("série nova (sem retrato anterior): só baseline, nunca evento", () => {
  assert.equal(decideLifecycleEvent(null, snap("Canceled", 3)), null);
  assert.equal(decideLifecycleEvent(null, snap("Returning Series", 5)), null);
});

test("cancelada: status virou Canceled", () => {
  assert.deepEqual(decideLifecycleEvent(snap("Returning Series", 3), snap("Canceled", 3)), { kind: "canceled", seasons: 3 });
  assert.deepEqual(decideLifecycleEvent(snap("Ended", 2), snap("Canceled", 2)), { kind: "canceled", seasons: 2 });
});

test("já era cancelada: sem novo aviso", () => {
  assert.equal(decideLifecycleEvent(snap("Canceled", 3), snap("Canceled", 3)), null);
});

test("renovada: número de temporadas subiu", () => {
  assert.deepEqual(decideLifecycleEvent(snap("Returning Series", 3), snap("Returning Series", 4)), { kind: "renewed", newSeasonNumber: 4 });
  assert.deepEqual(decideLifecycleEvent(snap("Ended", 3), snap("Returning Series", 4)), { kind: "renewed", newSeasonNumber: 4 });
  assert.deepEqual(decideLifecycleEvent(snap("Canceled", 3), snap("Returning Series", 4)), { kind: "renewed", newSeasonNumber: 4 });
});

test("sem mudança relevante: nenhum evento", () => {
  assert.equal(decideLifecycleEvent(snap("Returning Series", 3), snap("Returning Series", 3)), null);
  assert.equal(decideLifecycleEvent(snap("Returning Series", 3), snap("Ended", 3)), null); // terminou normalmente, não é cancelamento
  assert.equal(decideLifecycleEvent(snap("Returning Series", 3), snap("Returning Series", 2)), null); // correção do TMDB para baixo
});

test("campo ausente na resposta nunca gera evento", () => {
  assert.equal(decideLifecycleEvent(snap("Returning Series", 3), snap(null, null)), null);
  assert.equal(decideLifecycleEvent(snap("Returning Series", null), snap("Returning Series", 4)), null);
  assert.deepEqual(decideLifecycleEvent(snap(null, 3), snap(null, 4)), { kind: "renewed", newSeasonNumber: 4 }); // status ausente, mas temporadas comparáveis
});

test("cancelada e com temporada nova no mesmo instante: cancelada tem prioridade", () => {
  assert.deepEqual(decideLifecycleEvent(snap("Returning Series", 3), snap("Canceled", 4)), { kind: "canceled", seasons: 4 });
});

test("mergeSnapshot não apaga dado bom por campo ausente", () => {
  assert.deepEqual(mergeSnapshot(snap("Ended", 3), snap(null, 4)), snap("Ended", 4));
  assert.deepEqual(mergeSnapshot(snap("Ended", 3), snap("Canceled", null)), snap("Canceled", 3));
  assert.deepEqual(mergeSnapshot(null, snap("Ended", 3)), snap("Ended", 3));
});
