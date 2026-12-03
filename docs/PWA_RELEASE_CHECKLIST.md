# PWA installability checklist

**Current repository state:** a web app manifest, 192×192 and 512×512 PNG launcher icons, a separate 512×512 maskable PNG, and an app-shell service worker are present. This is a preparation checklist, not proof of installability on every browser/device.

## Repository checks

- [ ] Confirm `/manifest.json` is served with a valid JSON response and the correct MIME type.
- [ ] Verify `name`, `short_name`, `id`, `start_url`, `scope`, `display: standalone`, and theme/background colors.
- [ ] Provide reviewed 192×192 and 512×512 SVG icons from the canonical brand artwork; provide a maskable SVG variant with full-bleed background.
- [ ] Confirm all icon URLs return 200 and match their declared dimensions and MIME types.
- [ ] Confirm `/service-worker.js` is served from the app scope and registers only on secure origins.
- [ ] Verify the offline page and app shell load after a successful first visit.
- [ ] Verify service worker never caches `/api/*`, authentication, user-specific, or mutation responses.
- [ ] Verify cache version changes remove only obsolete app-shell caches.
- [ ] Add a CSP/security-header review for manifest, worker, fonts, scripts, and icons before production rollout.

## Browser and device verification

- [ ] Run the automated Chromium browser suite in CI.
- [ ] Test Chrome Android install prompt and manual “Install app” / “Add to Home screen”.
- [ ] Test standalone launch, splash screen, app icon, status bar color, orientation, and back navigation.
- [ ] Test offline first launch, offline subsequent launch, recovery after reconnect, and stale-cache behavior.
- [ ] Test Android keyboard open/close, rotation, safe areas, 320px–430px viewport widths, and touch target sizes.
- [ ] Test Safari/iOS separately; iOS install behavior and icon requirements differ from Chromium.
- [ ] Verify screen reader labels, focus visibility, reduced motion, and color contrast.

## Current limitations to close before release

- Vector SVG launcher assets are included and covered by automated artwork/reference checks; confirm SVG icon support and visual rendering on physical Android launchers before release.
- The repository CI browser suite validates Chromium behavior in a simulated mobile viewport; it is not a substitute for physical Android/iOS device testing.
- PWA installability is browser-, origin-, and policy-dependent. A passing repository test does not guarantee the install prompt will appear on every device.
- A production domain and HTTPS configuration must be verified before Digital Asset Links or final store packaging.
