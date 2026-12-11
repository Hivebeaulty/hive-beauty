// Onda 2, item 7 — Resumo da manhã: decisão pura de exibir ou não o card.
// O card só aparece quando há algo a mostrar; sem nada (dia fechado, sem
// pendência, sem aniversário, sem buraco), ele some em vez de ocupar a tela.
export function shouldShowMorning(input: {
  appointmentsToday: number;
  pendingCount: number;
  birthdaysToday: number;
  firstGap: string | null;
}): boolean {
  return (
    input.appointmentsToday > 0 ||
    input.pendingCount > 0 ||
    input.birthdaysToday > 0 ||
    input.firstGap !== null
  );
}
