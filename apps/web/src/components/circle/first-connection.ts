/**
 * The number on the first-connection screen: the network figure once it counts at least the person's direct
 * connections (and at least one person). Otherwise null, and the screen says it without a number, so a slow or
 * failed figure never stops the person from going on to the next screen.
 */
export function firstConnectionCount(people: number | null | undefined, direct: number): number | null {
  if (people == null || !Number.isFinite(people)) return null;
  return people >= Math.max(direct, 1) ? people : null;
}
