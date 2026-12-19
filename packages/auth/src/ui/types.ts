/** What an auth screen's server action answers (the apps' ActionResult has the same shape). */
export type AuthActionResult<T = undefined> =
  | { ok: true; data?: T; message?: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * A required choice an app asks on the create-account screen (events: what the business rents out, until
 * cars has its own app). `name` is the radio group's name, `param` the address parameter that carries it
 * between the auth screens.
 */
export type AuthChoice = {
  name: string;
  param: string;
  legend: string;
  required: string;
  initial: string | null;
  options: { value: string; label: string; sub: string }[];
  /** A business type that signs up somewhere else (property management has its own app). */
  link?: { label: string; sub: string; href: string };
};
