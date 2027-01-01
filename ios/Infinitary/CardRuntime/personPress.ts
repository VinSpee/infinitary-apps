/**
 * Whether the person's own press in this page stands: the page has focus, and either the browser's user activation or,
 * once that is gone, the press native code heard. An iPhone needs the second reading: WebKit counts each call from native
 * code as an activation and drops the page's as the call ends, the person's own with it, so a press made while one ran,
 * such as a ping or a push, would do nothing.
 */
export async function personPress(native: (message: { type: "press"; take: false }) => Promise<unknown>): Promise<boolean> {
  if (!document.hasFocus()) return false;
  if (navigator.userActivation.isActive) return true;
  return native({ type: "press", take: false }).then((pressed) => pressed === true, () => false);
}
