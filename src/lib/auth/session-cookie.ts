type SessionCookieEnvironment = {
  AUTH_COOKIE_SECURE?: string;
  NODE_ENV?: string;
};

export function isSessionCookieSecure(
  environment: SessionCookieEnvironment = process.env
): boolean {
  const setting = environment.AUTH_COOKIE_SECURE?.trim().toLowerCase();
  if (!setting) return environment.NODE_ENV === "production";
  if (setting === "true") return true;
  if (setting === "false") return false;
  throw new Error("AUTH_COOKIE_SECURE must be either true or false.");
}
