import { z } from "zod";

/**
 * A shared group the user files a session or channel under. It overrides each client's own
 * grouping, such as the sidebar's dates, and isn't activity, so it leaves `updatedAt` alone. Null
 * leaves the entity to that own grouping.
 */
export const entityGroupSchema = z.enum(["pinned", "archived"]).nullable();
export type EntityGroup = z.infer<typeof entityGroupSchema>;

/** A run of a list's entities, rendered under its title when it has one. */
export type EntitySection<T> = { title?: string; entities: T[] };

/**
 * Lays a list out around the shared groups, keeping its order within each section: Pinned leads,
 * the entities with no group follow in the sections `groupRest` splits them into (one by
 * default), and Archived closes it only when shown. The first of the list's own sections goes
 * untitled while nothing is pinned above it, and empty sections are left out afterward.
 */
export function groupEntities<T extends { group?: EntityGroup }>(
  entities: readonly T[],
  {
    showArchived = false,
    groupRest = (rest) => [{ entities: rest }],
  }: { showArchived?: boolean; groupRest?: (entities: T[]) => EntitySection<T>[] } = {},
): EntitySection<T>[] {
  const pinned = entities.filter(({ group }) => group === "pinned");
  const [first, ...rest] = groupRest(entities.filter(({ group }) => !group));
  const sections: EntitySection<T>[] = [
    { title: "Pinned", entities: pinned },
    ...(first ? [pinned.length > 0 ? first : { entities: first.entities }] : []),
    ...rest,
    {
      title: "Archived",
      entities: showArchived ? entities.filter(({ group }) => group === "archived") : [],
    },
  ];
  return sections.filter(({ entities }) => entities.length > 0);
}
