import { signInsTakenFrom } from "./forge";
import { KEY_FORMATS } from "./keyFormats";

/** The access tokens a code host takes as a web address's user name alone. */
const TOKEN_FORMS = [
  KEY_FORMATS.github,
  KEY_FORMATS.githubPat,
  KEY_FORMATS.gitlab,
  KEY_FORMATS.atlassian,
  // GitHub's first form, and Gitea's and Forgejo's: no GitHub user name is as long.
  /^[0-9a-f]{40}$/g,
];

const isToken = (user: string) =>
  user !== "" && TOKEN_FORMS.some((form) => user.replace(form, "") === "");

/**
 * Whether a remote's address holds a key the app keeps out of what it saves
 * (`withoutSignIn`): a password or token after the user name, or an access
 * token as the user name. Any other user name alone says who signs in, and a
 * token in a form not listed here is taken for one.
 */
export function addressHoldsKey(address: string): boolean {
  return signInsTakenFrom(address).some((signIn) => {
    const [, user = "", password = ""] = /^([^:]*):?(.*)$/s.exec(signIn) ?? [];
    return password !== "" || isToken(user);
  });
}
