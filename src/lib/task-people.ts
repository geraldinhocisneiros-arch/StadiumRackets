// Pessoas que podem ser responsáveis ou supervisoras de uma tarefa (Gestão).
// Lista fixa por id de perfil: só estas cinco aparecem nos seletores. Para
// trocar alguém, ajuste aqui (o id vem de profiles.id).
export interface TaskPerson {
  id: string;
  /** Nome curto mostrado nas telas. */
  label: string;
  /** Recepcionista: entra no atalho "Recepção (Vanessa + Daniela)". */
  reception?: boolean;
}

export const TASK_PEOPLE: TaskPerson[] = [
  { id: "a196c1ea-56ac-47a1-9440-018a6835e95a", label: "Johny" },
  { id: "20e6092a-50dd-4fd6-af78-a056cb4f5bb0", label: "Geraldo" },
  { id: "e8e8128d-0074-4a07-8c48-5a068375b963", label: "Daniela", reception: true },
  { id: "47df7655-d623-4a14-9d29-a62aa0f5e562", label: "Kiu" },
  { id: "13d0ae52-b4eb-41b4-9661-fcd5ea17bdc6", label: "Vanessa", reception: true },
];

const BY_ID = new Map(TASK_PEOPLE.map((p) => [p.id, p]));

export const RECEPTION_IDS = TASK_PEOPLE.filter((p) => p.reception).map((p) => p.id);

export function taskPersonLabel(id: string | null | undefined): string | null {
  return id ? (BY_ID.get(id)?.label ?? null) : null;
}
