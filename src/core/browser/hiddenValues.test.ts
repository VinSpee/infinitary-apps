import { describe, expect, it, vi } from "vitest";
import { HEX_DIGITS, madeUpKeys } from "../../../tests/helpers/madeUpKeys";
import { KEY_HIDDEN } from "../keyFormats";
import { HiddenValues } from "./hiddenValues";

/** The values a browser remembers hiding (docs/task-browser.md, "A signed-in page"), on made-up ones only. */

const draw = madeUpKeys(3_882);
const VALUE = draw(24);
const UUID = [8, 4, 4, 4, 12].map((length) => draw(length, HEX_DIGITS)).join("-");

function knowing(...values: string[]): HiddenValues {
  const known = new HiddenValues();
  for (const value of values) known.note(value);
  return known;
}

describe("the values a browser remembers hiding", () => {
  it("hides one wherever it stands whole, in any case, and keeps the rest", () => {
    const known = knowing(VALUE, UUID);
    expect(known.hide(`Copied ${VALUE}, then "${UUID.toUpperCase()}".`)).toBe(
      `Copied ${KEY_HIDDEN}, then "${KEY_HIDDEN}".`,
    );
    expect(known.hideAddress(`https://a.example/v1-${VALUE}.json?id=${UUID}`)).toBe(
      `https://a.example/v1-${KEY_HIDDEN}.json?id=${KEY_HIDDEN}`,
    );
  });

  it("leaves a longer word that only holds one, and a value too short to tell from a number", () => {
    const known = knowing(VALUE, "12345");
    for (const text of [`${VALUE}x`, `x${VALUE}`, "Order 12345", "https://a.example/12345"])
      expect(known.hideAddress(text)).toBe(text);
  });

  it("hides one an address writes escaped, however many times, and keeps the rest as written", () => {
    const known = knowing(UUID);
    const once = UUID.replaceAll("-", "%2D");
    const twice = once.replaceAll("%", "%25");
    for (const written of [once, twice, encodeURIComponent(twice)])
      expect(known.hideAddress(`https://a.example/a%20b/${written}/c%2Fd`)).toBe(
        `https://a.example/a%20b/${KEY_HIDDEN}/c%2Fd`,
      );
  });

  it("hides a code in spaced groups, with its spaces, without them and escaped", () => {
    const known = knowing("4821 7093");
    expect(known.hide("Used 4821 7093, then 48217093.")).toBe(
      `Used ${KEY_HIDDEN}, then ${KEY_HIDDEN}.`,
    );
    expect(known.hideAddress("https://a.example/4821%207093/x")).toBe(
      `https://a.example/${KEY_HIDDEN}/x`,
    );
    expect(known.hide("Call 4821 7094 or 821 7093")).toBe("Call 4821 7094 or 821 7093");
  });

  it("hides what an address holds past the escapes and the length it reads", () => {
    const known = knowing(UUID);
    let deep = UUID.replaceAll("-", "%2D");
    for (let layer = 0; layer < 8; layer += 1) deep = deep.replaceAll("%", "%25");
    expect(known.hideAddress(`Went to https://a.example/${deep} just now`)).toBe(
      `Went to ${KEY_HIDDEN} just now`,
    );
    const long = `https://a.example/${"x/".repeat(10_000)}${UUID}`;
    expect(known.hideAddress(`Went to ${long} just now`)).toBe(
      `Went to https://a.example/${KEY_HIDDEN} just now`,
    );
  });

  it("knows a very long value, or one of many with the same start, without hiding words that start the same", () => {
    const long = `ACCESS_TOKEN=${draw(300)}`;
    const many = Array.from({ length: 60 }, (_, n) => `services/a${"z".repeat(n)}`);
    const known = knowing(long, ...many);
    expect(known.hide(`${long} ${VALUE}`)).toBe(`${KEY_HIDDEN} ${VALUE}`);
    for (const value of many) expect(known.hide(value)).toBe(KEY_HIDDEN);
    for (const words of ["Accessibility and access_token", "services/billing/settings"])
      expect(known.hide(words)).toBe(words);
  });

  it("hides one after an escape of any kind, and gives an address that holds its content by its kind", () => {
    const known = knowing(VALUE, UUID);
    for (const code of ["%0A", "%0d%0a", "%09", "%C3%A9"])
      expect(known.hideAddress(`https://a.example/${UUID}${code}${VALUE}${code}x`)).toBe(
        `https://a.example/${KEY_HIDDEN}${code}${KEY_HIDDEN}${code}x`,
      );
    for (const content of [`text/plain,one two%0A${VALUE}`, `;base64,${btoa(`1\n${VALUE}`)}`])
      for (const before of ["", "The page moved to "])
        expect(known.hideAddress(`${before}data:${content}`)).toBe(`${before}(data: address)`);
    expect(known.hideAddress("Meta data: two, three")).toBe("Meta data: two, three");
  });

  it("says a key was hidden, and not that an address was only cut", () => {
    const known = knowing(VALUE);
    const hears = (address: string) => {
      let heard = false;
      known.hideAddress(address, () => {
        heard = true;
      });
      return heard;
    };
    expect(hears(`https://a.example/x%0A${VALUE}`)).toBe(true);
    expect(hears(`https://hc-ping.com/${UUID}`)).toBe(true);
    for (const cut of [
      `https://a.example/${"x/".repeat(10_000)}`,
      `https://a.example/%${"25".repeat(8)}41`,
      "data:text/csv,a%0Ab",
    ]) {
      expect(known.hideAddress(cut)).not.toBe(cut);
      expect(hears(cut)).toBe(false);
    }
  });

  it("looks for values a site chose in time that grows with the text alone", () => {
    const known = new HiddenValues();
    const digest = vi.spyOn(known as unknown as { digest: (value: string) => string }, "digest");
    for (let n = 3; n < 120; n += 1) known.note(`${"a-".repeat(n)}x`);
    digest.mockClear();
    known.hide(`${"a-".repeat(1_000)} ${"b-".repeat(1_000)}`);
    expect(digest.mock.calls.length).toBeLessThan(5_000);
    digest.mockClear();
    known.hideAddress(`https://a.example/%${"25".repeat(4_000)}41`);
    expect(digest.mock.calls.length).toBeLessThan(100);
  });

  it("hides a value noted for now only until that is forgotten, and one noted as well for good", () => {
    const known = knowing(VALUE);
    known.noteForNow(UUID);
    known.noteForNow(VALUE);
    known.noteForNow("for-now-then-kept");
    known.note("for-now-then-kept");
    expect(known.hide(UUID)).toBe(KEY_HIDDEN);
    known.forgetPassing();
    expect(known.hide(`${UUID} ${VALUE} for-now-then-kept`)).toBe(
      `${UUID} ${KEY_HIDDEN} ${KEY_HIDDEN}`,
    );
  });

  it("prefers the longest value that starts at a place", () => {
    const known = knowing(VALUE, `${VALUE}-${UUID}`);
    expect(known.hide(`${VALUE}-${UUID} ${VALUE}`)).toBe(`${KEY_HIDDEN} ${KEY_HIDDEN}`);
  });

  it("keeps no value it can give back", () => {
    const known = knowing(VALUE);
    const held = Object.values(known)
      .flatMap((part) => (part instanceof Map ? [...part.keys()] : [part]))
      .map(String)
      .join(" ");
    expect(held.toLowerCase()).not.toContain(VALUE.toLowerCase());
  });

  it("forgets its oldest value past the count it keeps, and one seen again is not the oldest", () => {
    const known = knowing("first-value", "second-value");
    known.note("first-value");
    for (let n = 1; n < 20_000; n += 1) known.note(`value-${100_000 + n}`);
    expect(known.hide("first-value second-value value-119999")).toBe(
      `${KEY_HIDDEN} second-value ${KEY_HIDDEN}`,
    );
  });
});
