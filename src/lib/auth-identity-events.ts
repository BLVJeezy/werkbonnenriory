/** Focus can emit SIGNED_IN again for the same account. It is not a new login. */
export function authIdentityEvents() {
  let userId: string | null = null;
  return (event: string, nextUserId: string | null): boolean => {
    if (event === "INITIAL_SESSION") { userId = nextUserId; return false; }
    if (event === "SIGNED_IN") {
      const changed = userId !== nextUserId;
      userId = nextUserId;
      return changed;
    }
    if (event === "SIGNED_OUT") { userId = null; return true; }
    return event === "USER_UPDATED";
  };
}