import { COURTS, isPickleballCourt, isTennisCourt } from "@/lib/court-map";

/** Filtro de esporte usado nas telas de disponibilidade. */
export type SportFilter = "all" | "tennis" | "pickleball";

export const courtMatchesSport = (court: number, sport: SportFilter): boolean =>
  sport === "all" ? true : sport === "tennis" ? isTennisCourt(court) : isPickleballCourt(court);

/** Quadras do esporte escolhido, na ordem do mapa. */
export const courtsForSport = (sport: SportFilter): number[] =>
  COURTS.filter((c) => courtMatchesSport(c, sport));

/** Texto para o título das mensagens: "", " (tênis)" ou " (pickleball)". */
export const sportSuffix = (sport: SportFilter): string =>
  sport === "tennis" ? " (tênis)" : sport === "pickleball" ? " (pickleball)" : "";
