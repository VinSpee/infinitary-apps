/**
 * Status lines the real built-in Tailscale helper (`tailscale-helper/`, on
 * tailscale.com v1.106.4) printed while it waited for sign-in, recorded for
 * outside issue #2113 against local control addresses, never Tailscale's own
 * service. The computer's own name is replaced with OS-HOSTNAME.
 */

/** The control address refused connections; the first line, before Tailscale's first try failed. */
export const NO_LINK_YET =
  '{"event":"status","backendState":"NeedsLogin","selfName":"OS-HOSTNAME","magicDnsEnabled":false,"httpsEnabled":false}';

/** The same refused control address about 5 seconds later, once Tailscale raised its login error. */
export const CONTROL_REFUSED =
  '{"event":"status","backendState":"NeedsLogin","selfName":"OS-HOSTNAME","magicDnsEnabled":false,"httpsEnabled":false,"loginError":"fetch control key: Get \\"http://127.0.0.1:60066/key?v=152\\": dial tcp 127.0.0.1:60066: connect: connection refused"}';

/** A control service that asks for sign-in: the first line carries its link. */
export const WITH_LINK =
  '{"event":"status","backendState":"NeedsLogin","authUrl":"http://127.0.0.1:57146/auth/329e2f8329ad470fc8cc","selfName":"OS-HOSTNAME","magicDnsEnabled":false,"httpsEnabled":false}';

/**
 * Written from the helper's code, never recorded: signed in on that page, on a
 * network that approves new devices. The helper names the page until it runs
 * (`readStatus`, tailscale-helper/bridge.go).
 */
export const APPROVAL_OWED =
  '{"event":"status","backendState":"NeedsMachineAuth","authUrl":"http://127.0.0.1:57146/auth/329e2f8329ad470fc8cc","selfName":"OS-HOSTNAME","magicDnsEnabled":false,"httpsEnabled":false}';
