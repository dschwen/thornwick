/** The story's three endings (ROADMAP 1), as the flags name them. */
export type Ending = 'help' | 'confront' | 'fallen';

export function endingOf(flags: Record<string, unknown>): Ending | null {
  if (flags.ending_fallen) return 'fallen';
  if (flags.ending_confront) return 'confront';
  if (flags.ending_help) return 'help';
  return null;
}
