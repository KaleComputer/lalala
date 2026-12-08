/**
 * `?connect=fresh`: the bar's not-yet-paired start (CONNECT TO T3 CODE), so it can be seen and
 * designed on a computer that is always connected. Nothing here touches the real connection.
 */
export const connectPreview =
  typeof location !== "undefined" && new URLSearchParams(location.search).get("connect") === "fresh";
