// The server has no traceroute on Windows, so the UI hides the button there.
export const isWindows = (): boolean =>
  typeof navigator !== 'undefined' && (/^Win/i.test(navigator.platform) || /Windows/i.test(navigator.userAgent));
