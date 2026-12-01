// Testes das regras puras de `movieRelease.ts`.
// Rodar: `deno test supabase/functions/_shared/movieRelease.test.ts`
// (ou, com Node 22+: `npx tsx --test supabase/functions/_shared/movieRelease.test.ts`).
import test from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  daysBetween,
  isFreshEnough,
  markerFor,
  pickBrazilTheatricalDate,
  planNextCheck,
  todayInSaoPaulo,
  type TmdbReleaseDatesCountry,
} from "./movieRelease.ts";

const br = (...releases: [string, number][]): TmdbReleaseDatesCountry[] => [
  { iso_3166_1: "US", release_dates: [{ release_date: "2026-01-01T00:00:00.000Z", type: 3 }] },
  { iso_3166_1: "BR", release_dates: releases.map(([release_date, type]) => ({ release_date, type })) },
];

test("todayInSaoPaulo usa o calendário de Brasília", () => {
  assert.equal(todayInSaoPaulo(new Date("2026-12-01T04:01:00Z")), "2026-12-01"); // 01:01 em Brasília
  assert.equal(todayInSaoPaulo(new Date("2026-12-01T02:59:00Z")), "2026-11-30"); // 23:59 de ontem em Brasília
});

test("addDays / daysBetween atravessam mês e ano", () => {
  assert.equal(addDays("2026-12-28", 7), "2027-01-04");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(daysBetween("2026-12-01", "2026-12-08"), 7);
  assert.equal(daysBetween("2026-12-08", "2026-12-01"), -7);
  assert.equal(daysBetween("2026-12-30", "2027-01-02"), 3);
});

test("pickBrazilTheatricalDate: só BR, só tipo 3", () => {
  assert.equal(pickBrazilTheatricalDate(br(["2026-12-04T00:00:00.000Z", 3]), "2026-12-01"), "2026-12-04");
  assert.equal(pickBrazilTheatricalDate(br(["2026-12-04T00:00:00.000Z", 2]), "2026-12-01"), null); // limitada não conta
  assert.equal(pickBrazilTheatricalDate(br(["2026-12-04T00:00:00.000Z", 4]), "2026-12-01"), null); // digital não conta
  assert.equal(pickBrazilTheatricalDate(br(["2026-12-04T00:00:00.000Z", 1]), "2026-12-01"), null); // festival não conta
  assert.equal(pickBrazilTheatricalDate([{ iso_3166_1: "US", release_dates: [{ release_date: "2026-12-04", type: 3 }] }], "2026-12-01"), null);
  assert.equal(pickBrazilTheatricalDate(undefined, "2026-12-01"), null);
  assert.equal(pickBrazilTheatricalDate([], "2026-12-01"), null);
});

test("pickBrazilTheatricalDate: várias datas — primeira de hoje em diante; senão a mais recente", () => {
  const dates = br(["2026-01-10T00:00:00.000Z", 3], ["2026-12-04T00:00:00.000Z", 3], ["2026-12-25T00:00:00.000Z", 3]);
  assert.equal(pickBrazilTheatricalDate(dates, "2026-12-01"), "2026-12-04");
  assert.equal(pickBrazilTheatricalDate(dates, "2026-12-04"), "2026-12-04"); // hoje conta como "de hoje em diante"
  assert.equal(pickBrazilTheatricalDate(dates, "2027-02-01"), "2026-12-25");
});

test("markerFor", () => {
  assert.equal(markerFor(7), 7);
  assert.equal(markerFor(1), 1);
  assert.equal(markerFor(0), 0);
  for (const d of [-1, 2, 3, 6, 8, 30]) assert.equal(markerFor(d), null);
});

test("planNextCheck: casos fixos", () => {
  const today = "2026-12-01";
  assert.deepEqual(planNextCheck(today, null), { state: "no_br_date", nextCheckOn: "2026-12-31" });
  assert.equal(planNextCheck(today, "2026-11-30").state, "released");
  assert.deepEqual(planNextCheck(today, "2026-12-01"), { state: "scheduled", nextCheckOn: "2026-12-02" }); // hoje
  assert.deepEqual(planNextCheck(today, "2026-12-09"), { state: "scheduled", nextCheckOn: "2026-12-02" }); // diff 8: diário
  assert.deepEqual(planNextCheck(today, "2026-12-10"), { state: "scheduled", nextCheckOn: "2026-12-02" }); // diff 9: cap = amanhã
  assert.deepEqual(planNextCheck(today, "2026-12-20"), { state: "scheduled", nextCheckOn: "2026-12-04" }); // diff 19: a cada 3 dias
  assert.deepEqual(planNextCheck(today, "2027-03-01"), { state: "scheduled", nextCheckOn: "2026-12-08" }); // longe: a cada 7 dias
});

test("planNextCheck: nenhuma consulta pula o dia em que faltam 8 dias (nenhum marco cai num buraco)", () => {
  const today = "2026-12-01";
  for (let diff = 0; diff <= 400; diff++) {
    const date = addDays(today, diff);
    const { state, nextCheckOn } = planNextCheck(today, date);
    assert.equal(state, "scheduled");
    assert.ok(nextCheckOn > today, `diff ${diff}: próxima consulta tem que ser depois de hoje`);
    // a próxima consulta cai no mais tardar no dia em que faltam 8 dias (ou amanhã, se já faltam <= 8)
    const latest = diff <= 8 ? addDays(today, 1) : addDays(date, -8);
    assert.ok(nextCheckOn <= latest, `diff ${diff}: ${nextCheckOn} passou de ${latest}`);
  }
});

test("simulação dia a dia: um filme sempre é consultado nos dias dos 3 marcos", () => {
  const release = "2026-12-31";
  let day = "2026-10-01";
  let due = day; // primeira consulta no dia 1
  const checkedOn = new Set<string>();
  while (day <= release) {
    if (day >= due) {
      checkedOn.add(day);
      due = planNextCheck(day, release).nextCheckOn;
    }
    day = addDays(day, 1);
  }
  for (const m of [7, 1, 0]) assert.ok(checkedOn.has(addDays(release, -m)), `marco ${m} sem consulta no mesmo dia`);
});

test("isFreshEnough", () => {
  const now = new Date("2026-12-01T04:01:00Z");
  assert.equal(isFreshEnough("2026-11-30T04:01:00Z", now), true); // 24 h
  assert.equal(isFreshEnough("2026-11-29T04:00:00Z", now), false); // 48 h
  assert.equal(isFreshEnough(null, now), false);
  assert.equal(isFreshEnough("lixo", now), false);
});
