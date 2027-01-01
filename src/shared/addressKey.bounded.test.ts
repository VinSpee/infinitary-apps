import { describe, expect, it } from "vitest";
import { addressHoldsKey } from "./addressKey";

/**
 * Whose address the note about saved keys is for
 * (docs/saved-data/project-addresses.md, "Telling the person"):
 *   An address holds a key exactly when a password, or an access token in a
 *   form listed here, stands in its sign-in. A user name alone is none.
 * Source: INF-23877's approved card. Bounded: every scheme, host, path and
 * sign-in below, together; what each sign-in holds is typed beside it.
 */

const SCHEMES = ["https", "http", "HTTPS", "ssh", "git", "git+ssh", "ftp"];
const HOSTS = ["git.example.com", "Git.Example.com:8443", "[2001:db8::1]:8443"];
const PATHS = ["", "/bakery/site.git", "/bakery/site@2.git", "/bakery/site:2.git?ref=main#top"];

/** Made-up tokens in the form each code host issues. */
const TOKENS = [
  "ghp_MadeUp0MadeUp1MadeUp2MadeUp3MadeUp45",
  "gho_MadeUp0MadeUp1MadeUp2MadeUp3MadeUp45",
  "github_pat_11MADEUP0madeup_MadeUp1MadeUp2",
  "glpat-made-up_0123456789",
  "ATATT3xMadeUp-0_1=2",
  "0123456789abcdef0123456789abcdef01234567",
];

const WITH_A_KEY = [
  "sam:made-up-key",
  ":made-up-key",
  "sam::",
  "sam:made-up-key@home",
  "sam:made-up%40key",
  'sam:it\'s"made"&<up>;$(1)',
  "x-access-token:made-up-key",
  ...TOKENS.map((token) => `oauth2:${token}`),
  ...TOKENS.map((token) => `${token}:x-oauth-basic`),
  // Passwords whose own marks end the address early, so no URL reader takes it.
  "sam:made/up",
  "sam:made?up",
  "sam:made#up",
];
const WITHOUT_ONE = ["", "sam", "sam:", "sam%40example.com", "git", "ghp", "my-ghp_notes", "glpat"];

const everyAddress = (signIn: string, schemes = SCHEMES) =>
  schemes.flatMap((scheme) =>
    HOSTS.flatMap((host) => PATHS.map((path) => `${scheme}://${signIn}@${host}${path}`)),
  );

describe("whether a project's address holds a key", () => {
  it.each(WITH_A_KEY)("finds the one in %s, in every address", (signIn) => {
    for (const address of everyAddress(signIn))
      expect(addressHoldsKey(address), address).toBe(true);
  });

  it.each(WITHOUT_ONE)("finds none in %j, in every address", (signIn) => {
    for (const address of everyAddress(signIn))
      expect(addressHoldsKey(address), address).toBe(false);
  });

  it.each(TOKENS)("finds %s standing alone in a web address", (token) => {
    for (const signIn of [token, `${token}:`])
      for (const address of everyAddress(signIn, ["https", "http", "HTTPS"]))
        expect(addressHoldsKey(address), address).toBe(true);
  });

  it("finds none in an address with no sign-in, or in git's other forms", () => {
    const plain = SCHEMES.flatMap((scheme) =>
      HOSTS.flatMap((host) => PATHS.map((path) => `${scheme}://${host}${path}`)),
    );
    for (const address of [
      ...plain,
      "git@github.com:bakery/site.git",
      "gh:bakery/site",
      "/Volumes/projects/site:1@2.git",
      "C:\\projects\\site.git",
      "",
    ])
      expect(addressHoldsKey(address), address).toBe(false);
  });
});
